import * as THREE from 'three';
import type { VoxelAttackType } from './useVoxelStore';

const POSE_CONFIG: Record<
  VoxelAttackType,
  {
    basePos: THREE.Vector3;
    baseRot: THREE.Euler;
    fingerCurl: number;
    auraColor: number;
  }
> = {
  // 手刀平舉
  slice: {
    basePos: new THREE.Vector3(0.46, -0.34, -0.68),
    baseRot: new THREE.Euler(-0.12, -0.35, 0.35),
    fingerCurl: 0.05,
    auraColor: 0x22d3ee,
  },
  // 握拳蓄力（直線飛彈）
  missile: {
    basePos: new THREE.Vector3(0.42, -0.38, -0.64),
    baseRot: new THREE.Euler(0.22, -0.2, 0.08),
    fingerCurl: 1.35,
    auraColor: 0xf97316,
  },
  // 托舉投擲（拋物線手榴彈）
  grenade: {
    basePos: new THREE.Vector3(0.45, -0.36, -0.62),
    baseRot: new THREE.Euler(0.35, -0.28, -0.15),
    fingerCurl: 0.95,
    auraColor: 0x10b981,
  },
  // 掌心向前
  push: {
    basePos: new THREE.Vector3(0.44, -0.32, -0.62),
    baseRot: new THREE.Euler(0.65, -0.15, -0.05),
    fingerCurl: 0.12,
    auraColor: 0xa855f7,
  },
};

export class FirstPersonHand {
  public readonly root = new THREE.Group();

  private armPivot = new THREE.Group();
  private fingers: THREE.Group[] = [];
  private auraMesh: THREE.Mesh;
  private auraMat: THREE.MeshBasicMaterial;
  private geometries: THREE.BufferGeometry[] = [];
  private materials: THREE.Material[] = [];

  private currentAttack: VoxelAttackType = 'slice';
  private walkTime = 0;
  private swingProgress = 1; // 1 = idle, 0 -> 1 = casting
  private currentCurl = 0.05;

  constructor() {
    const skinMat = new THREE.MeshLambertMaterial({ color: 0xe6b89c });
    const sleeveMat = new THREE.MeshLambertMaterial({ color: 0x334155 });
    const cuffMat = new THREE.MeshLambertMaterial({ color: 0x1e293b });
    this.auraMat = new THREE.MeshBasicMaterial({
      color: POSE_CONFIG.slice.auraColor,
      transparent: true,
      opacity: 0.28,
    });
    this.materials.push(skinMat, sleeveMat, cuffMat, this.auraMat);

    // Forearm (sleeve)
    const sleeveGeo = new THREE.BoxGeometry(0.16, 0.16, 0.42);
    const sleeve = new THREE.Mesh(sleeveGeo, sleeveMat);
    sleeve.position.set(0, -0.02, 0.24);
    this.armPivot.add(sleeve);
    this.geometries.push(sleeveGeo);

    // Wrist cuff
    const cuffGeo = new THREE.BoxGeometry(0.17, 0.17, 0.06);
    const cuff = new THREE.Mesh(cuffGeo, cuffMat);
    cuff.position.set(0, -0.02, 0.03);
    this.armPivot.add(cuff);
    this.geometries.push(cuffGeo);

    // Palm
    const palmGeo = new THREE.BoxGeometry(0.16, 0.12, 0.18);
    const palm = new THREE.Mesh(palmGeo, skinMat);
    palm.position.set(0, 0, -0.09);
    this.armPivot.add(palm);
    this.geometries.push(palmGeo);

    // Four simplified blocky fingers (allow curling for fist vs open palm/chop)
    const fingerGeo = new THREE.BoxGeometry(0.032, 0.036, 0.12);
    this.geometries.push(fingerGeo);
    const fingerOffsets = [-0.054, -0.018, 0.018, 0.054];
    for (const fx of fingerOffsets) {
      const pivot = new THREE.Group();
      pivot.position.set(fx, 0.01, -0.18);
      const finger = new THREE.Mesh(fingerGeo, skinMat);
      finger.position.set(0, 0, -0.055);
      pivot.add(finger);
      this.armPivot.add(pivot);
      this.fingers.push(pivot);
    }

    // Thumb
    const thumbGeo = new THREE.BoxGeometry(0.038, 0.04, 0.095);
    const thumb = new THREE.Mesh(thumbGeo, skinMat);
    thumb.position.set(-0.095, -0.01, -0.11);
    thumb.rotation.y = 0.42;
    this.armPivot.add(thumb);
    this.geometries.push(thumbGeo);

    // Subtle energy aura around palm to indicate active move
    const auraGeo = new THREE.SphereGeometry(0.11, 10, 10);
    this.auraMesh = new THREE.Mesh(auraGeo, this.auraMat);
    this.auraMesh.position.set(0, 0.01, -0.14);
    this.armPivot.add(this.auraMesh);
    this.geometries.push(auraGeo);

    this.root.add(this.armPivot);
    const initial = POSE_CONFIG.slice;
    this.root.position.copy(initial.basePos);
    this.root.rotation.copy(initial.baseRot);
  }

  public setAttackType(attack: VoxelAttackType): void {
    this.currentAttack = attack;
    this.auraMat.color.setHex(POSE_CONFIG[attack].auraColor);
  }

  public triggerCastAnimation(): void {
    this.swingProgress = 0;
  }

  public getCastOriginWorld(out = new THREE.Vector3()): THREE.Vector3 {
    this.auraMesh.getWorldPosition(out);
    return out;
  }

  public update(dt: number, isMoving: boolean): void {
    const target = POSE_CONFIG[this.currentAttack];

    if (isMoving) {
      this.walkTime += dt * 9;
    } else {
      this.walkTime += dt * 2.2;
    }

    const bobX = isMoving ? Math.cos(this.walkTime) * 0.02 : Math.cos(this.walkTime) * 0.005;
    const bobY = isMoving ? Math.abs(Math.sin(this.walkTime)) * 0.025 : Math.sin(this.walkTime) * 0.006;

    // Smoothly interpolate toward active pose
    const lerpFactor = Math.min(1, dt * 12);
    this.root.position.x = THREE.MathUtils.lerp(this.root.position.x, target.basePos.x + bobX, lerpFactor);
    this.root.position.y = THREE.MathUtils.lerp(this.root.position.y, target.basePos.y + bobY, lerpFactor);
    this.root.position.z = THREE.MathUtils.lerp(this.root.position.z, target.basePos.z, lerpFactor);

    this.root.rotation.x = THREE.MathUtils.lerp(this.root.rotation.x, target.baseRot.x, lerpFactor);
    this.root.rotation.y = THREE.MathUtils.lerp(this.root.rotation.y, target.baseRot.y, lerpFactor);
    this.root.rotation.z = THREE.MathUtils.lerp(this.root.rotation.z, target.baseRot.z, lerpFactor);

    // Finger curl interpolation
    this.currentCurl = THREE.MathUtils.lerp(this.currentCurl, target.fingerCurl, lerpFactor);
    for (const f of this.fingers) {
      f.rotation.x = -this.currentCurl;
    }

    // Cast swing animation on armPivot
    if (this.swingProgress < 1) {
      this.swingProgress = Math.min(1, this.swingProgress + dt * 3.8);
      const t = this.swingProgress;
      const pulse = Math.sin(t * Math.PI);

      if (this.currentAttack === 'slice') {
        // Horizontal chop across screen
        this.armPivot.position.set(-pulse * 0.32, pulse * 0.04, -pulse * 0.14);
        this.armPivot.rotation.set(-pulse * 0.25, pulse * 0.95, -pulse * 0.6);
      } else if (this.currentAttack === 'missile' || this.currentAttack === 'grenade') {
        // Punch thrust / throw recoil
        this.armPivot.position.set(0, pulse * 0.05, -pulse * 0.26);
        this.armPivot.rotation.set(-pulse * 0.45, 0, 0);
      } else {
        // Palm push forward
        this.armPivot.position.set(-pulse * 0.08, pulse * 0.06, -pulse * 0.3);
        this.armPivot.rotation.set(pulse * 0.25, pulse * 0.15, 0);
      }

      this.auraMat.opacity = 0.28 + pulse * 0.52;
      const scale = 1 + pulse * 0.65;
      this.auraMesh.scale.setScalar(scale);
    } else {
      this.armPivot.position.set(0, 0, 0);
      this.armPivot.rotation.set(0, 0, 0);
      this.auraMat.opacity = 0.22 + Math.sin(this.walkTime * 1.5) * 0.06;
      this.auraMesh.scale.setScalar(1);
    }
  }

  public dispose(): void {
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
  }
}
