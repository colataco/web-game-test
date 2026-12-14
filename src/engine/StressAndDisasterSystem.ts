import RAPIER from '@dimforge/rapier2d-compat';
import type { Graphics } from 'pixi.js';
import type { MaterialConfig } from './materials';
import type { DisasterType } from '../store/useGameStore';
import { getBiomeAtX } from './TerrainManager';

export interface PhysicsBlock {
  id: number;
  body: RAPIER.RigidBody;
  colliderHandles: number[];
  graphics: Graphics;
  material: MaterialConfig;
  inkCost: number;
  areaPx: number;
  /** Smoothed stress ratio: 0 (safe) -> 1.0 (fracture) */
  stress: number;
  /** Wood burning progress in volcano biome: 0 -> 1.0 (burns up) */
  burnLevel: number;
}

interface DebrisParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: number;
  life: number;
  maxLife: number;
  gravityScale: number;
}

interface WindStreak {
  x: number;
  y: number;
  length: number;
  speed: number;
  alpha: number;
}

interface WindHitSample {
  hitX: number;
  nx: number;
  ny: number;
}

const RAY_STEP_PX = 18;

function lerpColor(c1: number, c2: number, t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  const r1 = (c1 >> 16) & 0xff;
  const g1 = (c1 >> 8) & 0xff;
  const b1 = c1 & 0xff;
  const r2 = (c2 >> 16) & 0xff;
  const g2 = (c2 >> 8) & 0xff;
  const b2 = c2 & 0xff;
  const r = Math.round(r1 + (r2 - r1) * clamped);
  const g = Math.round(g1 + (g2 - g1) * clamped);
  const b = Math.round(b1 + (b2 - b1) * clamped);
  return (r << 16) | (g << 8) | b;
}

export class StressAndDisasterSystem {
  private debris: DebrisParticle[] = [];
  private windStreaks: WindStreak[] = [];
  private windHitsByRow = new Map<number, WindHitSample>();
  private envTime = 0;

  public spawnFractureDebris(x: number, y: number, color: number, count = 14): void {
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 70 + Math.random() * 220;
      const maxLife = 0.45 + Math.random() * 0.45;
      this.debris.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 60,
        size: 3 + Math.random() * 5,
        color,
        life: maxLife,
        maxLife,
        gravityScale: 1,
      });
    }
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(25);
    }
  }

  public applyEnvironmentAndDisasterForces(
    world: RAPIER.World,
    colliderToBlock: Map<number, PhysicsBlock>,
    disaster: DisasterType,
    dt: number,
    blocks: PhysicsBlock[],
    cameraX: number,
    screenWidth: number,
    screenHeight: number,
    pixelsPerMeter: number,
    onFracture: (block: PhysicsBlock) => void
  ): { shakeX: number; shakeY: number } {
    this.envTime += dt;
    let shakeX = 0;
    let shakeY = 0;

    const cameraBiome = getBiomeAtX(cameraX + screenWidth * 0.5);
    const windActive = disaster === 'wind' || cameraBiome === 'canyon';

    if (disaster === 'earthquake') {
      shakeX = Math.sin(this.envTime * 32) * 8 + Math.sin(this.envTime * 51) * 4;
      shakeY = Math.cos(this.envTime * 37) * 5;
      const impulseX = Math.sin(this.envTime * 24) * 0.7;
      for (const block of blocks) {
        const mass = block.body.mass();
        block.body.applyImpulse({ x: impulseX * mass, y: -0.09 * mass }, true);
      }
    }

    // Raycasting Wind: horizontal rays every RAY_STEP_PX with auto wind-blocking & torque
    this.windHitsByRow.clear();
    if (windActive) {
      const gust = 1 + 0.35 * Math.sin(this.envTime * 4.5);
      const baseStrength = disaster === 'wind' ? 4.2 : 2.6;
      const originX = Math.max(2, cameraX - 10);
      const originXM = originX / pixelsPerMeter;
      const maxToi = (screenWidth + 60) / pixelsPerMeter;
      const rayDir = { x: 1, y: 0 };

      for (let y = RAY_STEP_PX; y < screenHeight - 10; y += RAY_STEP_PX) {
        const ray = new RAPIER.Ray({ x: originXM, y: y / pixelsPerMeter }, rayDir);
        const hit = world.castRayAndGetNormal(ray, maxToi, true);
        if (!hit) continue;

        const hitPointM = ray.pointAt(hit.timeOfImpact);
        const hitX = hitPointM.x * pixelsPerMeter;
        const row = Math.floor(y / RAY_STEP_PX);
        this.windHitsByRow.set(row, {
          hitX,
          nx: hit.normal.x,
          ny: hit.normal.y,
        });

        const block = colliderToBlock.get(hit.collider.handle);
        if (!block) continue;

        // Vertical wall (|nx| = 1) takes 100% wind; sloped windbreaks take reduced wind
        const aeroFactor = 0.25 + 0.75 * Math.abs(hit.normal.x);
        const impulseX = baseStrength * gust * aeroFactor * dt;
        const liftY = hit.normal.y * baseStrength * gust * 0.35 * dt;

        block.body.applyImpulseAtPoint({ x: impulseX, y: liftY }, hitPointM, true);
      }
    }

    // Volcano heat: wood material burns over time in volcano biome (x >= 15000)
    const burnedBlocks: PhysicsBlock[] = [];
    for (const block of blocks) {
      const pos = block.body.translation();
      const worldX = pos.x * pixelsPerMeter;
      const worldY = pos.y * pixelsPerMeter;
      const blockBiome = getBiomeAtX(worldX);

      if (blockBiome === 'volcano' && block.material.id === 'wood') {
        block.burnLevel = Math.min(1.05, block.burnLevel + dt * 0.22);
        if (Math.random() < 0.28) {
          this.debris.push({
            x: worldX + (Math.random() - 0.5) * 28,
            y: worldY + (Math.random() - 0.5) * 16,
            vx: (Math.random() - 0.5) * 40,
            vy: -40 - Math.random() * 80,
            size: 2.5 + Math.random() * 2.5,
            color: Math.random() < 0.5 ? 0xf97316 : 0xef4444,
            life: 0.45,
            maxLife: 0.45,
            gravityScale: 0.2,
          });
        }
        if (block.burnLevel >= 1.0) {
          burnedBlocks.push(block);
        }
      }
    }

    for (const block of burnedBlocks) {
      const pos = block.body.translation();
      this.spawnFractureDebris(
        pos.x * pixelsPerMeter,
        pos.y * pixelsPerMeter,
        0xf97316,
        16
      );
      onFracture(block);
    }

    // Wind visual streaks that deflect/dissipate when hitting a building's hitPoint
    if (windActive) {
      if (this.windStreaks.length < 32 && Math.random() < 0.55) {
        this.windStreaks.push({
          x: Math.max(2, cameraX - 20),
          y: RAY_STEP_PX + Math.random() * (screenHeight - RAY_STEP_PX * 2),
          length: 36 + Math.random() * 68,
          speed: 580 + Math.random() * 420,
          alpha: 0.15 + Math.random() * 0.15,
        });
      }

      for (let i = this.windStreaks.length - 1; i >= 0; i--) {
        const s = this.windStreaks[i];
        s.x += s.speed * dt;

        const row = Math.floor(s.y / RAY_STEP_PX);
        const hitInfo = this.windHitsByRow.get(row);
        if (hitInfo && s.x + s.length >= hitInfo.hitX) {
          // Spawn a small deflected airflow puff sliding along the wall tangent
          const deflectVy = hitInfo.ny < 0 ? -140 : -90;
          this.debris.push({
            x: hitInfo.hitX - 2,
            y: s.y,
            vx: -35 + Math.random() * 20,
            vy: deflectVy + (Math.random() - 0.5) * 60,
            size: 3,
            color: 0xe0f2fe,
            life: 0.22,
            maxLife: 0.22,
            gravityScale: 0,
          });
          this.windStreaks.splice(i, 1);
          continue;
        }

        if (s.x > cameraX + screenWidth + 120) {
          this.windStreaks.splice(i, 1);
        }
      }
    } else if (this.windStreaks.length > 0) {
      this.windStreaks = [];
    }

    return { shakeX, shakeY };
  }

  public processStress(
    eventQueue: RAPIER.EventQueue,
    colliderToBlock: Map<number, PhysicsBlock>,
    blocks: PhysicsBlock[],
    dt: number,
    pixelsPerMeter: number,
    onFracture: (block: PhysicsBlock) => void
  ): void {
    const forceAccumulator = new Map<number, number>();

    eventQueue.drainContactForceEvents((event) => {
      const mag = event.totalForceMagnitude();
      if (mag <= 0) return;

      const b1 = colliderToBlock.get(event.collider1());
      if (b1) {
        forceAccumulator.set(b1.id, (forceAccumulator.get(b1.id) ?? 0) + mag);
      }
      const b2 = colliderToBlock.get(event.collider2());
      if (b2) {
        forceAccumulator.set(b2.id, (forceAccumulator.get(b2.id) ?? 0) + mag);
      }
    });

    const toFracture: PhysicsBlock[] = [];
    const alpha = Math.min(1, dt * 8);

    for (const block of blocks) {
      const rawForce = forceAccumulator.get(block.id) ?? 0;
      const instantRatio = rawForce / block.material.stressThreshold;
      block.stress = block.stress * (1 - alpha) + instantRatio * alpha;

      const visualDanger = Math.max(block.stress, block.burnLevel);
      if (block.burnLevel > 0.05) {
        // Burn gradient: yellow (ignition) -> orange (burning) -> charcoal black (nearly burnt out)
        const b = Math.min(1, block.burnLevel);
        block.graphics.tint =
          b < 0.5
            ? lerpColor(0xfacc15, 0xf97316, b / 0.5)
            : lerpColor(0xf97316, 0x1c1917, (b - 0.5) / 0.5);
      } else if (visualDanger < 0.25) {
        block.graphics.tint = 0xffffff;
      } else if (visualDanger < 0.65) {
        const t = (visualDanger - 0.25) / 0.4;
        block.graphics.tint = lerpColor(0xffffff, 0xfacc15, t);
      } else {
        const t = Math.min(1, (visualDanger - 0.65) / 0.35);
        block.graphics.tint = lerpColor(0xfacc15, 0xef4444, t);
      }

      if (block.stress >= 1.0) {
        toFracture.push(block);
      }
    }

    for (const block of toFracture) {
      const pos = block.body.translation();
      this.spawnFractureDebris(
        pos.x * pixelsPerMeter,
        pos.y * pixelsPerMeter,
        block.material.fillColor
      );
      onFracture(block);
    }
  }

  public updateAndRenderEffects(fxGraphics: Graphics, dt: number): void {
    fxGraphics.clear();

    for (const s of this.windStreaks) {
      fxGraphics
        .moveTo(s.x, s.y)
        .lineTo(s.x + s.length, s.y)
        .stroke({ color: 0xe0f2fe, width: 1.5, alpha: s.alpha });
    }

    for (let i = this.debris.length - 1; i >= 0; i--) {
      const p = this.debris[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.debris.splice(i, 1);
        continue;
      }
      p.vy += 520 * p.gravityScale * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      const alpha = Math.max(0, p.life / p.maxLife);
      fxGraphics
        .rect(p.x - p.size * 0.5, p.y - p.size * 0.5, p.size, p.size)
        .fill({ color: p.color, alpha });
    }
  }

  public clear(): void {
    this.debris = [];
    this.windStreaks = [];
    this.windHitsByRow.clear();
    this.envTime = 0;
  }
}
