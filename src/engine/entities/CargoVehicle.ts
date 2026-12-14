import RAPIER from '@dimforge/rapier2d-compat';
import { Container, Graphics } from 'pixi.js';

const CHASSIS_W = 80;
const CHASSIS_H = 20;
const WHEEL_R = 16;
const WHEEL_OFFSET_X = 26;
const WHEEL_OFFSET_Y = 14;
const CARGO_W = 26;
const CARGO_H = 22;

export class CargoVehicle {
  private readonly chassis: RAPIER.RigidBody;
  private readonly wheelLeft: RAPIER.RigidBody;
  private readonly wheelRight: RAPIER.RigidBody;
  private readonly cargo: RAPIER.RigidBody;
  private readonly joints: RAPIER.ImpulseJoint[] = [];

  private readonly chassisG: Graphics;
  private readonly wheelLeftG: Graphics;
  private readonly wheelRightG: Graphics;
  private readonly cargoG: Graphics;

  private readonly pixelsPerMeter: number;
  public cargoLost = false;

  constructor(
    world: RAPIER.World,
    layer: Container,
    spawnX: number,
    spawnY: number,
    pixelsPerMeter: number
  ) {
    this.pixelsPerMeter = pixelsPerMeter;
    const ppm = pixelsPerMeter;

    // 1. Chassis with front & rear bed guards
    this.chassis = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic().setTranslation(spawnX / ppm, spawnY / ppm)
    );
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(CHASSIS_W / 2 / ppm, CHASSIS_H / 2 / ppm)
        .setDensity(3.0)
        .setFriction(0.6),
      this.chassis
    );
    // Rear guard wall
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(4 / ppm, 12 / ppm)
        .setTranslation((-CHASSIS_W / 2 + 4) / ppm, (-CHASSIS_H / 2 - 10) / ppm)
        .setDensity(0.5),
      this.chassis
    );
    // Front cab wall
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(10 / ppm, 14 / ppm)
        .setTranslation((CHASSIS_W / 2 - 10) / ppm, (-CHASSIS_H / 2 - 12) / ppm)
        .setDensity(0.8),
      this.chassis
    );

    // 2. Left & Right Wheels
    const leftX = spawnX - WHEEL_OFFSET_X;
    const rightX = spawnX + WHEEL_OFFSET_X;
    const wheelY = spawnY + WHEEL_OFFSET_Y;

    this.wheelLeft = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic().setTranslation(leftX / ppm, wheelY / ppm)
    );
    world.createCollider(
      RAPIER.ColliderDesc.ball(WHEEL_R / ppm)
        .setDensity(1.8)
        .setFriction(0.95)
        .setRestitution(0.05),
      this.wheelLeft
    );

    this.wheelRight = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic().setTranslation(rightX / ppm, wheelY / ppm)
    );
    world.createCollider(
      RAPIER.ColliderDesc.ball(WHEEL_R / ppm)
        .setDensity(1.8)
        .setFriction(0.95)
        .setRestitution(0.05),
      this.wheelRight
    );

    // 3. Revolute wheel joints with contacts disabled between chassis & wheels
    const jLeft = world.createImpulseJoint(
      RAPIER.JointData.revolute(
        { x: -WHEEL_OFFSET_X / ppm, y: WHEEL_OFFSET_Y / ppm },
        { x: 0, y: 0 }
      ),
      this.chassis,
      this.wheelLeft,
      true
    );
    jLeft.setContactsEnabled(false);
    this.joints.push(jLeft);

    const jRight = world.createImpulseJoint(
      RAPIER.JointData.revolute(
        { x: WHEEL_OFFSET_X / ppm, y: WHEEL_OFFSET_Y / ppm },
        { x: 0, y: 0 }
      ),
      this.chassis,
      this.wheelRight,
      true
    );
    jRight.setContactsEnabled(false);
    this.joints.push(jRight);

    // 4. Unwelded Cargo Box resting in the flatbed
    this.cargo = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic().setTranslation(
        (spawnX - 10) / ppm,
        (spawnY - CHASSIS_H / 2 - CARGO_H / 2 - 4) / ppm
      )
    );
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(CARGO_W / 2 / ppm, CARGO_H / 2 / ppm)
        .setDensity(0.8)
        .setFriction(0.85)
        .setRestitution(0.05),
      this.cargo
    );

    // 5. Graphics
    this.chassisG = new Graphics();
    this.chassisG
      .roundRect(-CHASSIS_W / 2, -CHASSIS_H / 2, CHASSIS_W, CHASSIS_H, 4)
      .fill({ color: 0x38bdf8 })
      .stroke({ color: 0x0369a1, width: 2 });
    // Rear guard
    this.chassisG
      .rect(-CHASSIS_W / 2, -CHASSIS_H / 2 - 22, 8, 22)
      .fill({ color: 0x0284c7 });
    // Front cab
    this.chassisG
      .roundRect(CHASSIS_W / 2 - 22, -CHASSIS_H / 2 - 26, 22, 26, 3)
      .fill({ color: 0x0ea5e9 })
      .stroke({ color: 0x0369a1, width: 2 });

    const makeWheelG = () => {
      const g = new Graphics();
      g.circle(0, 0, WHEEL_R)
        .fill({ color: 0x1e293b })
        .stroke({ color: 0x94a3b8, width: 3 });
      g.moveTo(-WHEEL_R + 4, 0)
        .lineTo(WHEEL_R - 4, 0)
        .moveTo(0, -WHEEL_R + 4)
        .lineTo(0, WHEEL_R - 4)
        .stroke({ color: 0x64748b, width: 2 });
      return g;
    };

    this.wheelLeftG = makeWheelG();
    this.wheelRightG = makeWheelG();

    this.cargoG = new Graphics();
    this.cargoG
      .rect(-CARGO_W / 2, -CARGO_H / 2, CARGO_W, CARGO_H)
      .fill({ color: 0xf59e0b })
      .stroke({ color: 0x78350f, width: 2 });

    layer.addChild(this.chassisG);
    layer.addChild(this.cargoG);
    layer.addChild(this.wheelLeftG);
    layer.addChild(this.wheelRightG);
  }

  public getWorldPosition(): { x: number; y: number } {
    const pos = this.chassis.translation();
    return {
      x: pos.x * this.pixelsPerMeter,
      y: pos.y * this.pixelsPerMeter,
    };
  }

  public step(screenHeight: number): void {
    // Apply steady forward motor torque to both wheels
    this.wheelLeft.setAngvel(7.5, true);
    this.wheelRight.setAngvel(7.5, true);

    const cPos = this.chassis.translation();
    const cargoPos = this.cargo.translation();
    const distPx =
      Math.hypot(cargoPos.x - cPos.x, cargoPos.y - cPos.y) * this.pixelsPerMeter;

    if (
      distPx > 120 ||
      cargoPos.y * this.pixelsPerMeter > screenHeight + 120 ||
      cPos.y * this.pixelsPerMeter > screenHeight + 160
    ) {
      this.cargoLost = true;
    }
  }

  public render(): void {
    const ppm = this.pixelsPerMeter;
    const sync = (body: RAPIER.RigidBody, g: Graphics) => {
      const p = body.translation();
      g.position.set(p.x * ppm, p.y * ppm);
      g.rotation = body.rotation();
    };
    sync(this.chassis, this.chassisG);
    sync(this.wheelLeft, this.wheelLeftG);
    sync(this.wheelRight, this.wheelRightG);
    sync(this.cargo, this.cargoG);
  }

  public destroy(world: RAPIER.World, layer: Container): void {
    for (const j of this.joints) {
      world.removeImpulseJoint(j, true);
    }
    world.removeRigidBody(this.chassis);
    world.removeRigidBody(this.wheelLeft);
    world.removeRigidBody(this.wheelRight);
    world.removeRigidBody(this.cargo);

    layer.removeChild(this.chassisG);
    layer.removeChild(this.wheelLeftG);
    layer.removeChild(this.wheelRightG);
    layer.removeChild(this.cargoG);
    this.chassisG.destroy();
    this.wheelLeftG.destroy();
    this.wheelRightG.destroy();
    this.cargoG.destroy();
  }
}
