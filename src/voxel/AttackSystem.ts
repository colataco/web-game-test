import * as THREE from 'three';
import type { VoxelAttackType } from './useVoxelStore';
import { BLOCK_COLORS, type BlockType, type VoxelTerrain, voxelKey } from './VoxelTerrain';

/**
 * Unified attack input interface.
 * Phase 1 calls this from mouse/touch/HUD buttons;
 * Phase 2 webcam gesture recognition can call the exact same interface.
 */
export interface AttackTriggerAdapter {
  triggerAttack: (type: VoxelAttackType, origin: THREE.Vector3, dir: THREE.Vector3) => void;
}

interface DebrisPiece {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  rotVel: THREE.Vector3;
  life: number;
  maxLife: number;
}

interface BombProjectile {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  life: number;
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
  private debris: DebrisPiece[] = [];
  private projectiles: BombProjectile[] = [];
  private effects: VisualEffect[] = [];

  private debrisGeo = new THREE.BoxGeometry(0.32, 0.32, 0.32);
  private debrisMats = new Map<BlockType, THREE.MeshLambertMaterial>();
  private bombGeo = new THREE.SphereGeometry(0.24, 12, 12);
  private bombMat = new THREE.MeshBasicMaterial({ color: 0xf97316 });

  private cameraShake = 0;

  constructor(terrain: VoxelTerrain) {
    this.terrain = terrain;
    (Object.keys(BLOCK_COLORS) as BlockType[]).forEach((type) => {
      this.debrisMats.set(type, new THREE.MeshLambertMaterial({ color: BLOCK_COLORS[type] }));
    });
  }

  public triggerAttack(type: VoxelAttackType, origin: THREE.Vector3, dir: THREE.Vector3): void {
    const normalizedDir = dir.clone().normalize();
    if (type === 'slice') {
      this.performSlice(origin, normalizedDir);
    } else if (type === 'bomb') {
      this.launchBomb(origin, normalizedDir);
    } else {
      this.performPush(origin, normalizedDir);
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

    const removed = this.terrain.removeVoxels(toRemove);
    for (const item of removed) {
      const pos = new THREE.Vector3(item.coord.x, item.coord.y, item.coord.z);
      const impulse = right
        .clone()
        .multiplyScalar((Math.random() - 0.5) * 4)
        .addScaledVector(dir, 2 + Math.random() * 2)
        .add(new THREE.Vector3(0, 2.5 + Math.random() * 2, 0));
      this.spawnDebris(pos, item.type, impulse);
    }
  }

  private launchBomb(origin: THREE.Vector3, dir: THREE.Vector3): void {
    const mesh = new THREE.Mesh(this.bombGeo, this.bombMat);
    mesh.position.copy(origin).addScaledVector(dir, 0.7);
    this.group.add(mesh);

    this.projectiles.push({
      mesh,
      vel: dir.clone().multiplyScalar(22).add(new THREE.Vector3(0, 2.2, 0)),
      life: 2.5,
    });
  }

  private detonateAt(center: THREE.Vector3): void {
    const radius = 2.6;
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

    const removed = this.terrain.removeVoxels(toRemove);
    for (const item of removed) {
      // Cap debris count for smooth mobile FPS
      if (this.debris.length > 140) break;
      const pos = new THREE.Vector3(item.coord.x, item.coord.y, item.coord.z);
      const outward = pos.clone().sub(center);
      if (outward.lengthSq() < 0.01) outward.set(0, 1, 0);
      outward.normalize().multiplyScalar(5 + Math.random() * 5);
      outward.y += 3 + Math.random() * 3;
      this.spawnDebris(pos, item.type, outward);
    }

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

    const removed = this.terrain.removeVoxels(toRemove);
    for (const item of removed) {
      if (this.debris.length > 140) break;
      const pos = new THREE.Vector3(item.coord.x, item.coord.y, item.coord.z);
      const blast = dir
        .clone()
        .multiplyScalar(10 + Math.random() * 6)
        .add(new THREE.Vector3((Math.random() - 0.5) * 3, 2.5 + Math.random() * 3, (Math.random() - 0.5) * 3));
      this.spawnDebris(pos, item.type, blast);
    }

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

  private spawnDebris(pos: THREE.Vector3, type: BlockType, vel: THREE.Vector3): void {
    const mat = this.debrisMats.get(type);
    if (!mat) return;
    const mesh = new THREE.Mesh(this.debrisGeo, mat);
    mesh.position.copy(pos);
    this.group.add(mesh);

    this.debris.push({
      mesh,
      vel,
      rotVel: new THREE.Vector3(
        (Math.random() - 0.5) * 10,
        (Math.random() - 0.5) * 10,
        (Math.random() - 0.5) * 10
      ),
      life: 0,
      maxLife: 1.4 + Math.random() * 0.8,
    });
  }

  public update(dt: number): number {
    // Update projectiles
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      p.life -= dt;
      p.vel.y -= 14 * dt;
      p.mesh.position.addScaledVector(p.vel, dt);

      const gx = Math.round(p.mesh.position.x);
      const gy = Math.round(p.mesh.position.y);
      const gz = Math.round(p.mesh.position.z);

      const hitGround = this.terrain.hasVoxel(gx, gy, gz) || p.mesh.position.y <= 0.5;
      if (hitGround || p.life <= 0) {
        const impactPos = p.mesh.position.clone();
        this.group.remove(p.mesh);
        this.projectiles.splice(i, 1);
        this.detonateAt(impactPos);
      }
    }

    // Update debris
    for (let i = this.debris.length - 1; i >= 0; i--) {
      const d = this.debris[i];
      d.life += dt;
      d.vel.y -= 20 * dt;
      d.mesh.position.addScaledVector(d.vel, dt);
      d.mesh.rotation.x += d.rotVel.x * dt;
      d.mesh.rotation.y += d.rotVel.y * dt;
      d.mesh.rotation.z += d.rotVel.z * dt;

      const floorY = this.terrain.getHeightAt(d.mesh.position.x, d.mesh.position.z) + 0.16;
      if (d.mesh.position.y < floorY) {
        d.mesh.position.y = floorY;
        d.vel.y = Math.abs(d.vel.y) * 0.35;
        d.vel.x *= 0.72;
        d.vel.z *= 0.72;
      }

      const remaining = 1 - d.life / d.maxLife;
      if (remaining <= 0) {
        this.group.remove(d.mesh);
        this.debris.splice(i, 1);
      } else if (remaining < 0.3) {
        d.mesh.scale.setScalar(remaining / 0.3);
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

  public getDebrisCount(): number {
    return this.debris.length;
  }

  public clear(): void {
    for (const d of this.debris) this.group.remove(d.mesh);
    this.debris = [];
    for (const p of this.projectiles) this.group.remove(p.mesh);
    this.projectiles = [];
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
    this.debrisGeo.dispose();
    this.bombGeo.dispose();
    this.bombMat.dispose();
    for (const mat of this.debrisMats.values()) mat.dispose();
  }
}
