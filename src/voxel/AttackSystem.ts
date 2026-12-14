import * as THREE from 'three';
import { findDetachedGroups } from './connectivity';
import type { VoxelAttackType } from './useVoxelStore';
import type { VoxelPhysics } from './voxelPhysics';
import { voxelKey, type RemovedVoxel, type VoxelTerrain } from './VoxelTerrain';

/**
 * Unified attack input interface.
 * Phase 1 calls this from mouse/touch/HUD buttons;
 * Phase 2 webcam gesture recognition can call the exact same interface.
 */
export interface AttackTriggerAdapter {
  triggerAttack: (type: VoxelAttackType, origin: THREE.Vector3, dir: THREE.Vector3) => void;
}

const DEBRIS_LIFE_SECONDS = 2.5;
const DETACHED_GROUP_LIFE_SECONDS = 30;

const NEIGHBOR_OFFSETS: ReadonlyArray<readonly [number, number, number]> = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

interface Projectile {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  gravity: number;
  blastRadius: number;
  life: number;
}

interface SwordWave {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  dir: THREE.Vector3;
  bladeAxis: THREE.Vector3;
  speed: number;
  remainingDist: number;
}

interface VisualEffect {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  life: number;
  maxLife: number;
  growRate: number;
}

export class AttackSystem implements AttackTriggerAdapter {
  public readonly group = new THREE.Group();

  private terrain: VoxelTerrain;
  private physics: VoxelPhysics;
  private projectiles: Projectile[] = [];
  private swordWaves: SwordWave[] = [];
  private effects: VisualEffect[] = [];

  private missileGeo = new THREE.CylinderGeometry(0.09, 0.14, 0.72, 8);
  private missileMat = new THREE.MeshBasicMaterial({ color: 0xf97316 });
  private grenadeGeo = new THREE.SphereGeometry(0.24, 12, 12);
  private grenadeMat = new THREE.MeshBasicMaterial({ color: 0x10b981 });

  private cameraShake = 0;

  constructor(terrain: VoxelTerrain, physics: VoxelPhysics) {
    this.terrain = terrain;
    this.physics = physics;
  }

  public triggerAttack(type: VoxelAttackType, origin: THREE.Vector3, dir: THREE.Vector3): void {
    const normalizedDir = dir.clone().normalize();
    if (type === 'slice') {
      this.performSlice(origin, normalizedDir);
    } else if (type === 'missile') {
      this.launchMissile(origin, normalizedDir);
    } else if (type === 'grenade') {
      this.launchGrenade(origin, normalizedDir);
    } else {
      this.performPush(origin, normalizedDir);
    }
  }

  /**
   * Removes voxels, then turns any cells no longer connected to bedrock into falling rigid bodies.
   * Returns the voxels removed directly (the caller decides how to scatter them).
   */
  private carve(keys: Iterable<string>): RemovedVoxel[] {
    const removed = this.terrain.removeVoxels(keys);
    if (removed.length === 0) return removed;

    const touchedColumns = new Set<string>();
    const seeds: string[] = [];
    for (const r of removed) {
      touchedColumns.add(`${r.coord.x},${r.coord.z}`);
      for (const [dx, dy, dz] of NEIGHBOR_OFFSETS) {
        const nx = r.coord.x + dx;
        const ny = r.coord.y + dy;
        const nz = r.coord.z + dz;
        if (this.terrain.hasVoxel(nx, ny, nz)) {
          seeds.push(voxelKey(nx, ny, nz));
        }
      }
    }

    const groups = findDetachedGroups(this.terrain.getVoxelMap(), seeds);
    for (const group of groups) {
      this.terrain.removeVoxels(group.map((c) => c.key));
      for (const c of group) {
        touchedColumns.add(`${c.x},${c.z}`);
      }
      this.physics.spawnGroup(
        group,
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(0, 0, 0),
        DETACHED_GROUP_LIFE_SECONDS
      );
    }

    const columns = Array.from(touchedColumns, (col): [number, number] => {
      const [x, z] = col.split(',').map(Number);
      return [x, z];
    });
    this.physics.refreshColumns(columns);
    return removed;
  }

  /** Spawns each removed voxel as a small falling rigid body. */
  private scatter(removed: RemovedVoxel[], velocityFor: (pos: THREE.Vector3) => THREE.Vector3): void {
    for (const r of removed) {
      const pos = new THREE.Vector3(r.coord.x, r.coord.y, r.coord.z);
      const spin = new THREE.Vector3(
        (Math.random() - 0.5) * 10,
        (Math.random() - 0.5) * 10,
        (Math.random() - 0.5) * 10
      );
      this.physics.spawnGroup(
        [{ x: r.coord.x, y: r.coord.y, z: r.coord.z, type: r.type }],
        velocityFor(pos),
        spin,
        DEBRIS_LIFE_SECONDS
      );
    }
  }

  private performSlice(origin: THREE.Vector3, dir: THREE.Vector3): void {
    const raycaster = new THREE.Raycaster(origin, dir, 0.2, 26);
    const hit = this.terrain.raycast(raycaster, 26);

    const slashCenter = hit
      ? hit.point.clone()
      : origin.clone().addScaledVector(dir, 5.5);

    this.spawnSlashArc(slashCenter, dir);
    this.cameraShake = Math.max(this.cameraShake, 0.14);

    if (!hit) return;

    // Slice a horizontal/slightly-angled plane centered at the hit block
    const right = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 1, 0));
    if (right.lengthSq() < 0.001) right.set(1, 0, 0);
    right.normalize();

    const toRemove = new Set<string>();
    const cx = hit.coord.x;
    const cy = hit.coord.y;
    const cz = hit.coord.z;

    for (let along = -1; along <= 4; along++) {
      for (let across = -2; across <= 2; across++) {
        const px = Math.round(cx + dir.x * along + right.x * across);
        const py = Math.round(cy + across * 0.25);
        const pz = Math.round(cz + dir.z * along + right.z * across);
        if (this.terrain.hasVoxel(px, py, pz)) {
          toRemove.add(voxelKey(px, py, pz));
        }
      }
    }

    const removed = this.carve(toRemove);
    this.scatter(removed, () =>
      right
        .clone()
        .multiplyScalar((Math.random() - 0.5) * 4)
        .addScaledVector(dir, 2 + Math.random() * 2)
        .add(new THREE.Vector3(0, 2.5 + Math.random() * 2, 0))
    );
  }

  /**
   * Close-range swipe cut along a screen pointer ray.
   * Returns true if a voxel within 10 units was hit and cut.
   */
  public performSwipeCut(origin: THREE.Vector3, dir: THREE.Vector3): boolean {
    const normalizedDir = dir.clone().normalize();
    const raycaster = new THREE.Raycaster(origin, normalizedDir, 0.2, 10);
    const hit = this.terrain.raycast(raycaster, 10);
    if (!hit) return false;

    const toRemove = new Set<string>();
    const { x: cx, y: cy, z: cz } = hit.coord;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          if (dx * dx + dy * dy + dz * dz > 2) continue;
          const px = cx + dx;
          const py = cy + dy;
          const pz = cz + dz;
          if (this.terrain.hasVoxel(px, py, pz)) {
            toRemove.add(voxelKey(px, py, pz));
          }
        }
      }
    }

    if (toRemove.size === 0) return false;

    const removed = this.carve(toRemove);
    this.scatter(removed, () =>
      normalizedDir
        .clone()
        .multiplyScalar(2 + Math.random() * 2)
        .add(new THREE.Vector3((Math.random() - 0.5) * 3, 2 + Math.random() * 2, (Math.random() - 0.5) * 3))
    );
    this.spawnSlashArc(hit.point.clone(), normalizedDir);
    this.cameraShake = Math.max(this.cameraShake, 0.1);
    return true;
  }

  /** Launches a long-range sword-energy wave aligned with the user's swipe angle. */
  public launchSwordWave(origin: THREE.Vector3, dir: THREE.Vector3, slashAngle: number): void {
    const normalizedDir = dir.clone().normalize();
    const right = new THREE.Vector3().crossVectors(normalizedDir, new THREE.Vector3(0, 1, 0));
    if (right.lengthSq() < 0.001) right.set(1, 0, 0);
    right.normalize();
    const up = new THREE.Vector3().crossVectors(right, normalizedDir).normalize();

    const bladeAxis = right
      .clone()
      .multiplyScalar(Math.cos(slashAngle))
      .addScaledVector(up, Math.sin(slashAngle))
      .normalize();

    const geo = new THREE.BoxGeometry(3.4, 0.18, 0.75);
    const mat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.9,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.copy(origin).addScaledVector(normalizedDir, 1.4);
    mesh.lookAt(mesh.position.clone().add(normalizedDir));
    mesh.rotateZ(slashAngle);
    this.group.add(mesh);

    this.swordWaves.push({
      mesh,
      material: mat,
      dir: normalizedDir,
      bladeAxis,
      speed: 32,
      remainingDist: 28,
    });
    this.cameraShake = Math.max(this.cameraShake, 0.16);
  }

  private launchMissile(origin: THREE.Vector3, dir: THREE.Vector3): void {
    const mesh = new THREE.Mesh(this.missileGeo, this.missileMat);
    mesh.position.copy(origin).addScaledVector(dir, 0.8);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    this.group.add(mesh);

    this.projectiles.push({
      mesh,
      vel: dir.clone().multiplyScalar(34),
      gravity: 0,
      blastRadius: 2.4,
      life: 2.2,
    });
  }

  private launchGrenade(origin: THREE.Vector3, dir: THREE.Vector3): void {
    const mesh = new THREE.Mesh(this.grenadeGeo, this.grenadeMat);
    mesh.position.copy(origin).addScaledVector(dir, 0.7);
    this.group.add(mesh);

    this.projectiles.push({
      mesh,
      vel: dir.clone().multiplyScalar(17).add(new THREE.Vector3(0, 6.2, 0)),
      gravity: 18,
      blastRadius: 3.2,
      life: 3.2,
    });
  }

  private detonateAt(center: THREE.Vector3, radius = 2.6): void {
    const cx = Math.round(center.x);
    const cy = Math.round(center.y);
    const cz = Math.round(center.z);
    const rCeil = Math.ceil(radius);

    const toRemove = new Set<string>();
    for (let dx = -rCeil; dx <= rCeil; dx++) {
      for (let dy = -rCeil; dy <= rCeil; dy++) {
        for (let dz = -rCeil; dz <= rCeil; dz++) {
          if (dx * dx + dy * dy + dz * dz <= radius * radius) {
            const x = cx + dx;
            const y = cy + dy;
            const z = cz + dz;
            if (this.terrain.hasVoxel(x, y, z)) {
              toRemove.add(voxelKey(x, y, z));
            }
          }
        }
      }
    }

    const removed = this.carve(toRemove);
    this.scatter(removed, (pos) => {
      const outward = pos.clone().sub(center);
      if (outward.lengthSq() < 0.01) outward.set(0, 1, 0);
      outward.normalize().multiplyScalar(5 + Math.random() * 5);
      outward.y += 3 + Math.random() * 3;
      return outward;
    });

    this.spawnExplosionFlash(center);
    this.cameraShake = Math.max(this.cameraShake, 0.45);
  }

  private performPush(origin: THREE.Vector3, dir: THREE.Vector3): void {
    const coneLength = 7;
    const toRemove = new Set<string>();

    for (let dist = 1; dist <= coneLength; dist++) {
      const sample = origin.clone().addScaledVector(dir, dist);
      const spread = Math.min(2, Math.floor(dist * 0.4));
      const sx = Math.round(sample.x);
      const sy = Math.round(sample.y);
      const sz = Math.round(sample.z);

      for (let dx = -spread; dx <= spread; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (let dz = -spread; dz <= spread; dz++) {
            const x = sx + dx;
            const y = sy + dy;
            const z = sz + dz;
            if (this.terrain.hasVoxel(x, y, z)) {
              toRemove.add(voxelKey(x, y, z));
            }
          }
        }
      }
    }

    const removed = this.carve(toRemove);
    this.scatter(removed, () =>
      dir
        .clone()
        .multiplyScalar(10 + Math.random() * 6)
        .add(new THREE.Vector3((Math.random() - 0.5) * 3, 2.5 + Math.random() * 3, (Math.random() - 0.5) * 3))
    );

    const wavePos = origin.clone().addScaledVector(dir, 2.4);
    this.spawnShockwaveRing(wavePos, dir, 0xa855f7);
    this.cameraShake = Math.max(this.cameraShake, 0.22);
  }

  private spawnSlashArc(pos: THREE.Vector3, dir: THREE.Vector3): void {
    const geo = new THREE.RingGeometry(0.8, 1.35, 20, 1, -Math.PI * 0.4, Math.PI * 0.8);
    const mat = new THREE.MeshBasicMaterial({
      color: 0x22d3ee,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.9,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.copy(pos);
    mesh.lookAt(pos.clone().add(dir));
    mesh.rotateX(Math.PI * 0.45);
    this.group.add(mesh);

    this.effects.push({
      mesh,
      material: mat,
      life: 0,
      maxLife: 0.24,
      growRate: 3.5,
    });
  }

  private spawnExplosionFlash(pos: THREE.Vector3): void {
    const geo = new THREE.SphereGeometry(0.8, 12, 12);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xfb923c,
      transparent: true,
      opacity: 0.85,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.copy(pos);
    this.group.add(mesh);

    this.effects.push({
      mesh,
      material: mat,
      life: 0,
      maxLife: 0.35,
      growRate: 7.5,
    });
  }

  private spawnShockwaveRing(pos: THREE.Vector3, dir: THREE.Vector3, colorHex: number): void {
    const geo = new THREE.RingGeometry(0.35, 0.55, 24);
    const mat = new THREE.MeshBasicMaterial({
      color: colorHex,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.85,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.copy(pos);
    mesh.lookAt(pos.clone().add(dir));
    this.group.add(mesh);

    this.effects.push({
      mesh,
      material: mat,
      life: 0,
      maxLife: 0.3,
      growRate: 8,
    });
  }

  public update(dt: number): number {
    // Update projectiles (straight missiles & parabolic grenades)
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      p.life -= dt;
      if (p.gravity > 0) {
        p.vel.y -= p.gravity * dt;
      }
      p.mesh.position.addScaledVector(p.vel, dt);

      const gx = Math.round(p.mesh.position.x);
      const gy = Math.round(p.mesh.position.y);
      const gz = Math.round(p.mesh.position.z);

      const hitGround = this.terrain.hasVoxel(gx, gy, gz) || p.mesh.position.y <= 0.5;
      if (hitGround || p.life <= 0) {
        const impactPos = p.mesh.position.clone();
        this.group.remove(p.mesh);
        this.projectiles.splice(i, 1);
        this.detonateAt(impactPos, p.blastRadius);
      }
    }

    // Update long-range sword waves
    for (let i = this.swordWaves.length - 1; i >= 0; i--) {
      const wave = this.swordWaves[i];
      const stepDist = wave.speed * dt;
      wave.mesh.position.addScaledVector(wave.dir, stepDist);
      wave.remainingDist -= stepDist;

      const toRemove = new Set<string>();
      for (let across = -2; across <= 2; across++) {
        const sample = wave.mesh.position.clone().addScaledVector(wave.bladeAxis, across * 0.75);
        const gx = Math.round(sample.x);
        const gy = Math.round(sample.y);
        const gz = Math.round(sample.z);
        if (this.terrain.hasVoxel(gx, gy, gz)) {
          toRemove.add(voxelKey(gx, gy, gz));
        }
      }

      if (toRemove.size > 0) {
        const removed = this.carve(toRemove);
        this.scatter(removed, () =>
          wave.dir
            .clone()
            .multiplyScalar(3 + Math.random() * 2)
            .add(new THREE.Vector3(0, 2 + Math.random() * 2, 0))
        );
      }

      if (wave.remainingDist <= 0) {
        this.group.remove(wave.mesh);
        wave.mesh.geometry.dispose();
        wave.material.dispose();
        this.swordWaves.splice(i, 1);
      } else if (wave.remainingDist < 6) {
        wave.material.opacity = (wave.remainingDist / 6) * 0.9;
      }
    }

    // Update visual effects
    for (let i = this.effects.length - 1; i >= 0; i--) {
      const fx = this.effects[i];
      fx.life += dt;
      const ratio = fx.life / fx.maxLife;
      if (ratio >= 1) {
        this.group.remove(fx.mesh);
        fx.mesh.geometry.dispose();
        fx.material.dispose();
        this.effects.splice(i, 1);
      } else {
        const s = 1 + fx.life * fx.growRate;
        fx.mesh.scale.setScalar(s);
        fx.material.opacity = (1 - ratio) * 0.85;
      }
    }

    // Decay camera shake
    const currentShake = this.cameraShake;
    this.cameraShake = Math.max(0, this.cameraShake - dt * 1.8);
    return currentShake;
  }

  public clear(): void {
    for (const p of this.projectiles) this.group.remove(p.mesh);
    this.projectiles = [];
    for (const w of this.swordWaves) {
      this.group.remove(w.mesh);
      w.mesh.geometry.dispose();
      w.material.dispose();
    }
    this.swordWaves = [];
    for (const fx of this.effects) {
      this.group.remove(fx.mesh);
      fx.mesh.geometry.dispose();
      fx.material.dispose();
    }
    this.effects = [];
    this.cameraShake = 0;
  }

  public dispose(): void {
    this.clear();
    this.missileGeo.dispose();
    this.missileMat.dispose();
    this.grenadeGeo.dispose();
    this.grenadeMat.dispose();
  }
}
