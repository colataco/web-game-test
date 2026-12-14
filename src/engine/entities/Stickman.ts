import RAPIER from '@dimforge/rapier2d-compat';
import { Container, Graphics } from 'pixi.js';
import { sampleTerrainY } from '../TerrainManager';

const HALF_SEG_PX = 14;
const RADIUS_PX = 8;
const TOTAL_HALF_H_PX = HALF_SEG_PX + RADIUS_PX; // 22px

export class Stickman {
  public readonly body: RAPIER.RigidBody;
  private readonly collider: RAPIER.Collider;
  private readonly graphics: Graphics;
  private readonly pixelsPerMeter: number;

  private moveDir = 0;
  private jumpQueued = false;
  private isGrounded = false;
  private facing = 1;
  private walkPhase = 0;

  constructor(
    world: RAPIER.World,
    layer: Container,
    spawnX: number,
    spawnY: number,
    pixelsPerMeter: number
  ) {
    this.pixelsPerMeter = pixelsPerMeter;

    const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(spawnX / pixelsPerMeter, spawnY / pixelsPerMeter)
      .lockRotations();
    this.body = world.createRigidBody(bodyDesc);

    const colDesc = RAPIER.ColliderDesc.capsule(
      HALF_SEG_PX / pixelsPerMeter,
      RADIUS_PX / pixelsPerMeter
    )
      .setDensity(1.2)
      .setFriction(0.15)
      .setRestitution(0.05);
    this.collider = world.createCollider(colDesc, this.body);

    this.graphics = new Graphics();
    layer.addChild(this.graphics);
  }

  public getGrounded(): boolean {
    return this.isGrounded;
  }

  public setMoveDir(dir: -1 | 0 | 1): void {
    this.moveDir = dir;
    if (dir !== 0) this.facing = dir;
  }

  public requestJump(): void {
    this.jumpQueued = true;
  }

  public getWorldPosition(): { x: number; y: number } {
    const pos = this.body.translation();
    return {
      x: pos.x * this.pixelsPerMeter,
      y: pos.y * this.pixelsPerMeter,
    };
  }

  public step(world: RAPIER.World, dt: number, screenHeight: number): void {
    const pos = this.body.translation();
    const vel = this.body.linvel();

    // Respawn safely above terrain if fallen into a chasm
    if (pos.y * this.pixelsPerMeter > screenHeight + 220) {
      const safeX = Math.max(80, pos.x * this.pixelsPerMeter);
      const safeY = sampleTerrainY(safeX, screenHeight) - 80;
      this.body.setTranslation(
        { x: safeX / this.pixelsPerMeter, y: safeY / this.pixelsPerMeter },
        true
      );
      this.body.setLinvel({ x: 0, y: 0 }, true);
      return;
    }

    // Short downward raycast from feet for ground detection
    const footOrigin = {
      x: pos.x,
      y: pos.y + (TOTAL_HALF_H_PX - 2) / this.pixelsPerMeter,
    };
    const ray = new RAPIER.Ray(footOrigin, { x: 0, y: 1 });
    const hit = world.castRay(
      ray,
      10 / this.pixelsPerMeter,
      true,
      undefined,
      undefined,
      this.collider
    );
    this.isGrounded = hit !== null;

    // Horizontal movement
    const targetVx = this.moveDir * 5.2;
    const accel = this.isGrounded ? 18 : 8;
    const nextVx = vel.x + (targetVx - vel.x) * Math.min(1, accel * dt);

    let nextVy = vel.y;
    if (this.jumpQueued) {
      if (this.isGrounded) {
        nextVy = -9.5;
      }
      this.jumpQueued = false;
    }

    this.body.setLinvel({ x: nextVx, y: nextVy }, true);

    if (Math.abs(nextVx) > 0.3 && this.isGrounded) {
      this.walkPhase += Math.abs(nextVx) * dt * 3.2;
    } else if (this.isGrounded) {
      this.walkPhase *= 0.85;
    }
  }

  public render(): void {
    const pos = this.body.translation();
    const x = pos.x * this.pixelsPerMeter;
    const y = pos.y * this.pixelsPerMeter;

    const g = this.graphics;
    g.clear();
    g.position.set(x, y);

    const swing = this.isGrounded ? Math.sin(this.walkPhase) * 9 : 6;
    const armSwing = this.isGrounded ? -Math.sin(this.walkPhase) * 7 : -6;

    // Backpack cargo box
    const packX = -this.facing * 9;
    g.rect(packX - 5, -9, 10, 12)
      .fill({ color: 0xf59e0b })
      .stroke({ color: 0x78350f, width: 1.5 });

    // Head
    g.circle(0, -16, 6)
      .fill({ color: 0xf8fafc })
      .stroke({ color: 0x0f172a, width: 2 });

    // Torso
    g.moveTo(0, -10).lineTo(0, 6).stroke({ color: 0xf8fafc, width: 3, cap: 'round' });

    // Legs
    g.moveTo(0, 6)
      .lineTo(swing, 21)
      .moveTo(0, 6)
      .lineTo(-swing, 21)
      .stroke({ color: 0xf8fafc, width: 3, cap: 'round' });

    // Arms
    g.moveTo(0, -6)
      .lineTo(armSwing + this.facing * 4, 4)
      .moveTo(0, -6)
      .lineTo(-armSwing + this.facing * 2, 4)
      .stroke({ color: 0xe2e8f0, width: 2.5, cap: 'round' });
  }

  public destroy(world: RAPIER.World, layer: Container): void {
    world.removeRigidBody(this.body);
    layer.removeChild(this.graphics);
    this.graphics.destroy();
  }
}
