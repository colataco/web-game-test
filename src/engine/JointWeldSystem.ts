import RAPIER from '@dimforge/rapier2d-compat';
import type { Graphics } from 'pixi.js';
import type { PhysicsBlock } from './StressAndDisasterSystem';
import { sampleTerrainY, type TerrainManager } from './TerrainManager';
import type { Vec2 } from './StrokeProcessor';

const WELD_MARGIN_PX = 8;
const TERRAIN_WELD_DIST_PX = 12;

interface AABB {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

interface WeldJoint {
  joint: RAPIER.ImpulseJoint;
  blockAId: number;
  blockBId: number | null; // null when welded to terrain
  bodyA: RAPIER.RigidBody;
  bodyB: RAPIER.RigidBody;
  /** Local anchor on bodyA in meters */
  localAnchorA: Vec2;
  /** Local anchor on bodyB in meters */
  localAnchorB: Vec2;
  breakThresholdPx: number;
  stressRatio: number;
}

function worldToLocal(body: RAPIER.RigidBody, worldPtM: Vec2): Vec2 {
  const pos = body.translation();
  const rot = body.rotation();
  const dx = worldPtM.x - pos.x;
  const dy = worldPtM.y - pos.y;
  const cos = Math.cos(-rot);
  const sin = Math.sin(-rot);
  return {
    x: dx * cos - dy * sin,
    y: dx * sin + dy * cos,
  };
}

function localToWorld(body: RAPIER.RigidBody, localPtM: Vec2): Vec2 {
  const pos = body.translation();
  const rot = body.rotation();
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  return {
    x: pos.x + localPtM.x * cos - localPtM.y * sin,
    y: pos.y + localPtM.x * sin + localPtM.y * cos,
  };
}

function getBlockAABB(block: PhysicsBlock): AABB {
  const bounds = block.graphics.getLocalBounds();
  const x = block.graphics.position.x;
  const y = block.graphics.position.y;
  return {
    minX: x + bounds.minX,
    minY: y + bounds.minY,
    maxX: x + bounds.maxX,
    maxY: y + bounds.maxY,
  };
}

function expandAABB(box: AABB, margin: number): AABB {
  return {
    minX: box.minX - margin,
    minY: box.minY - margin,
    maxX: box.maxX + margin,
    maxY: box.maxY + margin,
  };
}

function intersectAABB(a: AABB, b: AABB): AABB | null {
  const minX = Math.max(a.minX, b.minX);
  const minY = Math.max(a.minY, b.minY);
  const maxX = Math.min(a.maxX, b.maxX);
  const maxY = Math.min(a.maxY, b.maxY);
  if (minX <= maxX && minY <= maxY) {
    return { minX, minY, maxX, maxY };
  }
  return null;
}

export class JointWeldSystem {
  private joints: WeldJoint[] = [];
  private time = 0;

  public weldNewBlock(
    world: RAPIER.World,
    newBlock: PhysicsBlock,
    existingBlocks: PhysicsBlock[],
    terrainManager: TerrainManager | null,
    screenHeight: number,
    pixelsPerMeter: number
  ): void {
    const newBox = getBlockAABB(newBlock);
    const expandedNew = expandAABB(newBox, WELD_MARGIN_PX);

    // 1. Weld to overlapping existing blocks
    for (const other of existingBlocks) {
      if (other.id === newBlock.id) continue;
      const otherBox = getBlockAABB(other);
      const overlap = intersectAABB(expandedNew, otherBox);
      if (!overlap) continue;

      const anchorWorldPx: Vec2 = {
        x: (overlap.minX + overlap.maxX) * 0.5,
        y: (overlap.minY + overlap.maxY) * 0.5,
      };

      const anchorWorldM: Vec2 = {
        x: anchorWorldPx.x / pixelsPerMeter,
        y: anchorWorldPx.y / pixelsPerMeter,
      };

      const localA = worldToLocal(newBlock.body, anchorWorldM);
      const localB = worldToLocal(other.body, anchorWorldM);
      const angleDiff = other.body.rotation() - newBlock.body.rotation();

      const jointData = RAPIER.JointData.fixed(localA, 0, localB, angleDiff);
      const joint = world.createImpulseJoint(jointData, newBlock.body, other.body, true);
      joint.setContactsEnabled(false);

      const breakThresholdPx = Math.min(
        newBlock.material.jointBreakStrainPx,
        other.material.jointBreakStrainPx
      );

      this.joints.push({
        joint,
        blockAId: newBlock.id,
        blockBId: other.id,
        bodyA: newBlock.body,
        bodyB: other.body,
        localAnchorA: localA,
        localAnchorB: localB,
        breakThresholdPx,
        stressRatio: 0,
      });
    }

    // 2. Anchor to terrain surface if block bottom touches or overlaps terrain
    if (terrainManager) {
      const sampleXs = [
        newBox.minX + (newBox.maxX - newBox.minX) * 0.25,
        (newBox.minX + newBox.maxX) * 0.5,
        newBox.minX + (newBox.maxX - newBox.minX) * 0.75,
      ];

      for (const sx of sampleXs) {
        const terrainY = sampleTerrainY(sx, screenHeight);
        if (newBox.maxY >= terrainY - TERRAIN_WELD_DIST_PX && newBox.minY <= terrainY + 24) {
          const terrainBody = terrainManager.getChunkBodyAtX(sx);
          if (!terrainBody) continue;

          const anchorWorldM: Vec2 = {
            x: sx / pixelsPerMeter,
            y: terrainY / pixelsPerMeter,
          };

          const localA = worldToLocal(newBlock.body, anchorWorldM);
          const localB = worldToLocal(terrainBody, anchorWorldM);
          const angleDiff = terrainBody.rotation() - newBlock.body.rotation();

          const jointData = RAPIER.JointData.fixed(localA, 0, localB, angleDiff);
          const joint = world.createImpulseJoint(jointData, newBlock.body, terrainBody, true);
          joint.setContactsEnabled(false);

          this.joints.push({
            joint,
            blockAId: newBlock.id,
            blockBId: null,
            bodyA: newBlock.body,
            bodyB: terrainBody,
            localAnchorA: localA,
            localAnchorB: localB,
            breakThresholdPx: newBlock.material.jointBreakStrainPx * 1.25,
            stressRatio: 0,
          });
          // One solid terrain anchor per block is enough unless wide
          break;
        }
      }
    }
  }

  public updateAndRender(
    world: RAPIER.World,
    jointsGraphics: Graphics,
    dt: number,
    pixelsPerMeter: number,
    onSnap: (worldX: number, worldY: number) => void
  ): void {
    jointsGraphics.clear();
    this.time += dt;
    const alpha = Math.min(1, dt * 12);

    for (let i = this.joints.length - 1; i >= 0; i--) {
      const wj = this.joints[i];
      const worldA = localToWorld(wj.bodyA, wj.localAnchorA);
      const worldB = localToWorld(wj.bodyB, wj.localAnchorB);

      const dxPx = (worldA.x - worldB.x) * pixelsPerMeter;
      const dyPx = (worldA.y - worldB.y) * pixelsPerMeter;
      const strainPx = Math.hypot(dxPx, dyPx);

      const instantRatio = strainPx / wj.breakThresholdPx;
      wj.stressRatio = wj.stressRatio * (1 - alpha) + instantRatio * alpha;

      const midX = ((worldA.x + worldB.x) * 0.5) * pixelsPerMeter;
      const midY = ((worldA.y + worldB.y) * 0.5) * pixelsPerMeter;

      if (strainPx >= wj.breakThresholdPx) {
        world.removeImpulseJoint(wj.joint, true);
        this.joints.splice(i, 1);
        onSnap(midX, midY);
        continue;
      }

      // Stress tiers: <0.3 white, 0.3-0.7 orange, >0.7 red blinking warning
      let color = 0xffffff;
      if (wj.stressRatio >= 0.7) {
        const blinkOn = Math.sin(this.time * 14) > 0;
        color = blinkOn ? 0xef4444 : 0xfca5a5;
      } else if (wj.stressRatio >= 0.3) {
        color = 0xf97316;
      }

      const radius = 3.5 + Math.min(2.5, wj.stressRatio * 2.5);
      jointsGraphics
        .circle(midX, midY, radius)
        .fill({ color })
        .stroke({ color: 0x0f172a, width: 1.5 });
    }
  }

  public removeJointsForBlock(world: RAPIER.World, blockId: number): void {
    for (let i = this.joints.length - 1; i >= 0; i--) {
      const wj = this.joints[i];
      if (wj.blockAId === blockId || wj.blockBId === blockId) {
        world.removeImpulseJoint(wj.joint, true);
        this.joints.splice(i, 1);
      }
    }
  }

  public getJointCount(): number {
    return this.joints.length;
  }

  public clear(world: RAPIER.World): void {
    for (const wj of this.joints) {
      world.removeImpulseJoint(wj.joint, true);
    }
    this.joints = [];
  }
}
