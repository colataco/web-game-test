import * as THREE from 'three';
import { findDetachedGroups } from './connectivity';
import type { VoxelAttackType } from './useVoxelStore';
import type { DynamicBody, VoxelPhysics } from './voxelPhysics';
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
const MAX_DECALS = 150;
const DECAL_COOL_SECONDS = 2.2;
const MAX_PARTICLES = 180;
const MAX_BURN_ZONES = 16;
/** Half thickness of the kerf slab (voxel centers within this distance of the blade plane are cut). */
const KERF_HALF_THICKNESS = 0.5;
const KERF_RADIUS_SLICE = 2.8;
const KERF_RADIUS_SWIPE = 2.4;

function createBulletHoleTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, size, size);
    const cx = size * 0.5;
    const cy = size * 0.5;

    // Outer scorched halo
    const grad = ctx.createRadialGradient(cx, cy, size * 0.08, cx, cy, size * 0.48);
    grad.addColorStop(0, 'rgba(12, 10, 10, 0.98)');
    grad.addColorStop(0.35, 'rgba(35, 24, 20, 0.92)');
    grad.addColorStop(0.62, 'rgba(255, 160, 80, 0.72)');
    grad.addColorStop(1, 'rgba(20, 16, 14, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.48, 0, Math.PI * 2);
    ctx.fill();

    // Radial impact cracks
    ctx.strokeStyle = 'rgba(15, 12, 10, 0.85)';
    ctx.lineWidth = 1.6;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + (i % 2) * 0.22;
      const r0 = size * 0.14;
      const r1 = size * (0.34 + (i % 3) * 0.05);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
      ctx.lineTo(cx + Math.cos(a + 0.12) * ((r0 + r1) * 0.5), cy + Math.sin(a + 0.12) * ((r0 + r1) * 0.5));
      ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
      ctx.stroke();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createSlagPuddleTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, size, size);
    const cx = size * 0.5;
    const cy = size * 0.5;
    const grad = ctx.createRadialGradient(cx, cy, size * 0.06, cx, cy, size * 0.46);
    grad.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
    grad.addColorStop(0.55, 'rgba(255, 220, 180, 0.82)');
    grad.addColorStop(1, 'rgba(255, 140, 60, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.ellipse(cx, cy, size * 0.44, size * 0.36, 0.3, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createSlashDecalTexture(): THREE.CanvasTexture {
  const w = 128;
  const h = 32;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, w, h);
    // Outer scorched glow
    const grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, 'rgba(255,255,255,0)');
    grad.addColorStop(0.18, 'rgba(255,255,255,0.85)');
    grad.addColorStop(0.5, 'rgba(255,255,255,1)');
    grad.addColorStop(0.82, 'rgba(255,255,255,0.85)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');

    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(2, h * 0.5);
    ctx.quadraticCurveTo(w * 0.5, 2, w - 2, h * 0.5);
    ctx.quadraticCurveTo(w * 0.5, h - 2, 2, h * 0.5);
    ctx.closePath();
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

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
  isGrenade: boolean;
}

interface SwordWave {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  dir: THREE.Vector3;
  cutNormal: THREE.Vector3;
  strokeId: number;
  sampleOffsets: THREE.Vector3[];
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

interface SlashDecal {
  mesh: THREE.Mesh;
  parent: THREE.Object3D;
  material: THREE.MeshBasicMaterial;
  age: number;
  hotColor: THREE.Color;
  coolColor: THREE.Color;
}

interface FireParticle {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  vel: THREE.Vector3;
  age: number;
  maxLife: number;
  kind: 'fire' | 'smoke';
}

interface BurnZone {
  position: THREE.Vector3;
  remaining: number;
  emitAccum: number;
}

export class AttackSystem implements AttackTriggerAdapter {
  public readonly group = new THREE.Group();

  private terrain: VoxelTerrain;
  private physics: VoxelPhysics;
  private projectiles: Projectile[] = [];
  private swordWaves: SwordWave[] = [];
  private effects: VisualEffect[] = [];
  private decals: SlashDecal[] = [];
  private particles: FireParticle[] = [];
  private burnZones: BurnZone[] = [];
  private debrisEmitAccum = 0;

  private missileGeo = new THREE.CylinderGeometry(0.09, 0.14, 0.72, 8);
  private missileMat = new THREE.MeshBasicMaterial({ color: 0xf97316 });
  private grenadeGeo = new THREE.SphereGeometry(0.24, 12, 12);
  private grenadeMat = new THREE.MeshBasicMaterial({ color: 0x10b981 });
  private decalGeo = new THREE.PlaneGeometry(1, 0.28);
  private roundDecalGeo = new THREE.PlaneGeometry(1, 1);
  private particleGeo = new THREE.BoxGeometry(0.16, 0.16, 0.16);
  private decalTex = createSlashDecalTexture();
  private bulletHoleTex = createBulletHoleTexture();
  private slagTex = createSlagPuddleTexture();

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
    this.terrain.markScorchedAround(removed.map((r) => r.coord));
    return removed;
  }

  private pushDecal(entry: SlashDecal): void {
    if (this.decals.length >= MAX_DECALS) {
      const oldest = this.decals.shift()!;
      oldest.parent.remove(oldest.mesh);
      oldest.material.dispose();
    }
    entry.parent.add(entry.mesh);
    this.decals.push(entry);
  }

  /** Leaves a persistent 3D slash decal on a voxel surface that cools from glowing hot to charred dark. */
  private spawnSlashDecal(
    point: THREE.Vector3,
    normal: THREE.Vector3,
    length = 1.6,
    hotHex = 0x38bdf8
  ): void {
    const hotColor = new THREE.Color(hotHex);
    const coolColor = new THREE.Color(0x181412);
    const mat = new THREE.MeshBasicMaterial({
      map: this.decalTex,
      color: hotColor.clone(),
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    const mesh = new THREE.Mesh(this.decalGeo, mat);
    mesh.position.copy(point).addScaledVector(normal, 0.03);
    mesh.lookAt(mesh.position.clone().add(normal));
    mesh.rotateZ((Math.random() - 0.5) * Math.PI);
    mesh.scale.set(length, 1, 1);

    this.pushDecal({ mesh, parent: this.group, material: mat, age: 0, hotColor, coolColor });
  }

  /** Spawns a bullet-hole / impact decal; when attachToRoot is provided, it tumbles with the fragment. */
  private spawnImpactDecal(
    point: THREE.Vector3,
    normal: THREE.Vector3,
    size = 0.85,
    attachToRoot?: THREE.Group
  ): void {
    const hotColor = new THREE.Color(0xff9a3c);
    const coolColor = new THREE.Color(0x26211f);
    const mat = new THREE.MeshBasicMaterial({
      map: this.bulletHoleTex,
      color: hotColor.clone(),
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    const mesh = new THREE.Mesh(this.roundDecalGeo, mat);
    mesh.scale.set(size, size, 1);

    if (attachToRoot) {
      const invQ = attachToRoot.quaternion.clone().invert();
      const localPos = point.clone().sub(attachToRoot.position).applyQuaternion(invQ);
      const localNor = normal.clone().applyQuaternion(invQ).normalize();
      mesh.position.copy(localPos).addScaledVector(localNor, 0.03);
      mesh.lookAt(mesh.position.clone().add(localNor));
      mesh.rotateZ(Math.random() * Math.PI * 2);
      this.pushDecal({ mesh, parent: attachToRoot, material: mat, age: 0, hotColor, coolColor });
    } else {
      mesh.position.copy(point).addScaledVector(normal, 0.03);
      mesh.lookAt(mesh.position.clone().add(normal));
      mesh.rotateZ(Math.random() * Math.PI * 2);
      this.pushDecal({ mesh, parent: this.group, material: mat, age: 0, hotColor, coolColor });
    }
  }

  /** Spawns a glowing molten slag puddle on the surface beneath a melting fragment. */
  private spawnSlagDecal(position: THREE.Vector3): void {
    const surfaceY = this.physics.getSurfaceY(position.x, position.z, position.y + 0.5);
    const y = surfaceY !== null ? surfaceY + 0.03 : Math.max(0.53, position.y - 0.4);
    const hotColor = new THREE.Color(0xff6b1a);
    const coolColor = new THREE.Color(0x2d2928);
    const mat = new THREE.MeshBasicMaterial({
      map: this.slagTex,
      color: hotColor.clone(),
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    const mesh = new THREE.Mesh(this.roundDecalGeo, mat);
    mesh.position.set(position.x, y, position.z);
    mesh.rotation.x = -Math.PI / 2;
    mesh.rotation.z = Math.random() * Math.PI * 2;
    const s = 1.1 + Math.random() * 0.7;
    mesh.scale.set(s, s, 1);
    this.pushDecal({ mesh, parent: this.group, material: mat, age: 0, hotColor, coolColor });
  }

  private spawnFireParticle(origin: THREE.Vector3, kind: 'fire' | 'smoke'): void {
    if (this.particles.length >= MAX_PARTICLES) {
      const oldest = this.particles.shift()!;
      this.group.remove(oldest.mesh);
      oldest.material.dispose();
    }
    const color =
      kind === 'fire'
        ? Math.random() < 0.5
          ? 0xfef08a
          : 0xf97316
        : 0x3f3f46;
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: kind === 'fire' ? 0.92 : 0.6,
    });
    const mesh = new THREE.Mesh(this.particleGeo, mat);
    mesh.position.set(
      origin.x + (Math.random() - 0.5) * 0.7,
      origin.y + Math.random() * 0.35,
      origin.z + (Math.random() - 0.5) * 0.7
    );
    const s = kind === 'fire' ? 0.9 + Math.random() * 0.7 : 1.1 + Math.random() * 0.9;
    mesh.scale.setScalar(s);
    this.group.add(mesh);

    this.particles.push({
      mesh,
      material: mat,
      vel: new THREE.Vector3(
        (Math.random() - 0.5) * (kind === 'fire' ? 0.8 : 1.2),
        kind === 'fire' ? 1.8 + Math.random() * 1.4 : 1.2 + Math.random() * 0.9,
        (Math.random() - 0.5) * (kind === 'fire' ? 0.8 : 1.2)
      ),
      age: 0,
      maxLife: kind === 'fire' ? 0.45 + Math.random() * 0.25 : 0.9 + Math.random() * 0.5,
      kind,
    });
  }

  private addBurnZone(position: THREE.Vector3, duration = 4.5): void {
    if (this.burnZones.length >= MAX_BURN_ZONES) {
      this.burnZones.shift();
    }
    this.burnZones.push({ position: position.clone(), remaining: duration, emitAccum: 0 });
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

  /**
   * Marks solid voxels inside a thin slab around the blade plane (within radius of center) as `cut`.
   * Cut voxels stay solid and are non-conductive, so connectivity decides what actually falls.
   */
  private markKerf(center: THREE.Vector3, normal: THREE.Vector3, radius: number): Array<{ x: number; y: number; z: number }> {
    const reach = Math.ceil(radius);
    const cx = Math.round(center.x);
    const cy = Math.round(center.y);
    const cz = Math.round(center.z);
    const marked: Array<{ x: number; y: number; z: number }> = [];
    const rel = new THREE.Vector3();

    for (let dx = -reach; dx <= reach; dx++) {
      for (let dy = -reach; dy <= reach; dy++) {
        for (let dz = -reach; dz <= reach; dz++) {
          const x = cx + dx;
          const y = cy + dy;
          const z = cz + dz;
          rel.set(x - center.x, y - center.y, z - center.z);
          if (rel.lengthSq() > radius * radius) continue;
          if (Math.abs(rel.dot(normal)) > KERF_HALF_THICKNESS + 1e-6) continue;
          if (!this.terrain.hasVoxel(x, y, z)) continue;
          if (this.terrain.getVoxelType(x, y, z) === 'cut') continue;
          if (this.terrain.setVoxelType(x, y, z, 'cut')) {
            marked.push({ x, y, z });
          }
        }
      }
    }

    if (marked.length > 0) this.terrain.commitVoxelChanges();
    return marked;
  }

  /** Seeds for connectivity: the kerf cells themselves plus every solid neighbor touching them. */
  private kerfSeeds(kerf: ReadonlyArray<{ x: number; y: number; z: number }>): string[] {
    const seeds: string[] = [];
    const seen = new Set<string>();
    const add = (k: string): void => {
      if (!seen.has(k)) {
        seen.add(k);
        seeds.push(k);
      }
    };
    for (const c of kerf) {
      add(voxelKey(c.x, c.y, c.z));
      for (const [dx, dy, dz] of NEIGHBOR_OFFSETS) {
        const nx = c.x + dx;
        const ny = c.y + dy;
        const nz = c.z + dz;
        if (this.terrain.hasVoxel(nx, ny, nz)) add(voxelKey(nx, ny, nz));
      }
    }
    return seeds;
  }

  private kerfCentroid(kerf: ReadonlyArray<{ x: number; y: number; z: number }>): THREE.Vector3 {
    const sum = new THREE.Vector3();
    for (const c of kerf) sum.add(new THREE.Vector3(c.x, c.y, c.z));
    return sum.multiplyScalar(1 / Math.max(1, kerf.length));
  }

  /**
   * Re-evaluates connectivity from the seeds and turns every group no longer anchored to bedrock
   * into a falling body. Cut (kerf) voxels are non-conductive, so a structure severed by a kerf falls.
   */
  private settleDetached(seeds: Iterable<string>, cutPlane: { point: THREE.Vector3; normal: THREE.Vector3 }): void {
    const touchedColumns = new Set<string>();
    const groups = findDetachedGroups(this.terrain.getVoxelMap(), seeds, 0, (t) => t !== 'cut');
    for (const group of groups) {
      this.terrain.removeVoxels(group.map((c) => c.key));
      for (const c of group) {
        touchedColumns.add(`${c.x},${c.z}`);
      }
      this.physics.spawnGroup(
        group,
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(0, 0, 0),
        DETACHED_GROUP_LIFE_SECONDS,
        undefined,
        cutPlane
      );
    }

    if (touchedColumns.size === 0) return;
    const columns = Array.from(touchedColumns, (col): [number, number] => {
      const [x, z] = col.split(',').map(Number);
      return [x, z];
    });
    this.physics.refreshColumns(columns);
  }

  /** Cut-plane normal for a blade moving along dir: horizontal, perpendicular to the motion. */
  private bladeNormal(dir: THREE.Vector3): THREE.Vector3 {
    const normal = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 1, 0));
    if (normal.lengthSq() < 0.001) normal.set(1, 0, 0);
    return normal.normalize();
  }

  private performSlice(origin: THREE.Vector3, dir: THREE.Vector3): void {
    const raycaster = new THREE.Raycaster(origin, dir, 0.2, 26);
    const hit = this.terrain.raycast(raycaster, 26);

    // A falling fragment in front of the wall takes the cut instead of the terrain
    const debris = this.physics.raycastDebris(origin, dir, 26);
    if (debris && (!hit || debris.distance < hit.point.distanceTo(origin))) {
      this.spawnSlashArc(debris.point.clone(), dir);
      this.cameraShake = Math.max(this.cameraShake, 0.14);
      this.physics.splitDebris(debris.entry, debris.point, this.bladeNormal(dir), dir.clone().multiplyScalar(2));
      return;
    }

    const slashCenter = hit
      ? hit.point.clone()
      : origin.clone().addScaledVector(dir, 5.5);

    this.spawnSlashArc(slashCenter, dir);
    this.cameraShake = Math.max(this.cameraShake, 0.14);

    if (!hit) return;

    // Horizontal blade plane through the hit point: mark a kerf slab, then let connectivity decide what falls
    const planeNormal = new THREE.Vector3(0, 1, 0);
    const kerf = this.markKerf(hit.point, planeNormal, KERF_RADIUS_SLICE);
    if (kerf.length === 0) return;

    this.settleDetached(this.kerfSeeds(kerf), {
      point: this.kerfCentroid(kerf),
      normal: planeNormal,
    });
    this.spawnSlashDecal(hit.point, hit.normal, 2.2, 0x38bdf8);
  }

  /**
   * Close-range swipe cut along a screen pointer ray.
   * Returns true if a voxel or falling fragment within 10 units was hit and cut.
   */
  public performSwipeCut(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    swipeDirWorld?: THREE.Vector3,
    strokeId = -1
  ): boolean {
    const normalizedDir = dir.clone().normalize();
    const raycaster = new THREE.Raycaster(origin, normalizedDir, 0.2, 10);
    const hit = this.terrain.raycast(raycaster, 10);

    // Compute true 3D cut-plane normal from the actual swipe trajectory when available
    let cutNormal = this.bladeNormal(normalizedDir);
    if (swipeDirWorld && swipeDirWorld.lengthSq() > 1e-4) {
      const candidate = new THREE.Vector3().crossVectors(swipeDirWorld, normalizedDir);
      if (candidate.lengthSq() > 1e-4) {
        cutNormal = candidate.normalize();
      }
    }

    // A falling fragment closer than the wall takes the cut instead
    const debris = this.physics.raycastDebris(origin, normalizedDir, 10);
    if (debris && (!hit || debris.distance < hit.point.distanceTo(origin))) {
      this.physics.splitDebris(
        debris.entry,
        debris.point,
        cutNormal,
        normalizedDir.clone().multiplyScalar(2),
        strokeId
      );
      this.spawnSlashArc(debris.point.clone(), normalizedDir);
      this.cameraShake = Math.max(this.cameraShake, 0.1);
      return true;
    }

    if (!hit) return false;

    // Mark a kerf along the swipe's blade plane; connectivity decides which parts fall
    const kerf = this.markKerf(hit.point, cutNormal, KERF_RADIUS_SWIPE);
    if (kerf.length === 0) return false;

    this.settleDetached(this.kerfSeeds(kerf), {
      point: this.kerfCentroid(kerf),
      normal: cutNormal,
    });
    this.spawnSlashDecal(hit.point, hit.normal, 1.5, 0x38bdf8);
    this.spawnSlashArc(hit.point.clone(), normalizedDir);
    this.cameraShake = Math.max(this.cameraShake, 0.1);
    return true;
  }

  /** Launches a long-range sword-energy wave whose 3D ribbon matches the exact swipe trajectory. */
  public launchSwordWave(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    localPoints: ReadonlyArray<{ x: number; y: number }>,
    cameraRight: THREE.Vector3,
    cameraUp: THREE.Vector3,
    strokeId = -1
  ): void {
    const normalizedDir = dir.clone().normalize();
    const pts =
      localPoints.length >= 2
        ? localPoints
        : [
            { x: -0.2, y: 0 },
            { x: 0.2, y: 0 },
          ];

    // Measure normalized arc length and scale into world units (2.5 .. 7.5 voxels)
    let arcLen = 0;
    for (let i = 1; i < pts.length; i++) {
      arcLen += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    }
    const targetWorldLen = Math.max(2.5, Math.min(7.5, arcLen * 11));
    const scale = targetWorldLen / Math.max(arcLen, 0.001);

    const offsets3D = pts.map((p) =>
      cameraRight
        .clone()
        .multiplyScalar(p.x * scale)
        .addScaledVector(cameraUp, p.y * scale)
    );

    // Build a tapered ribbon blade along the 3D swipe trajectory, extending along normalizedDir
    const positions: number[] = [];
    const indices: number[] = [];
    const n = offsets3D.length;
    const maxHalfDepth = 0.65;

    for (let i = 0; i < n; i++) {
      const t = n > 1 ? i / (n - 1) : 0.5;
      const taper = 0.25 + 0.75 * Math.sin(t * Math.PI);
      const halfDepth = maxHalfDepth * taper;
      const p = offsets3D[i];

      const front = p.clone().addScaledVector(normalizedDir, halfDepth);
      const back = p.clone().addScaledVector(normalizedDir, -halfDepth);
      positions.push(front.x, front.y, front.z, back.x, back.y, back.z);

      if (i < n - 1) {
        const a = i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        indices.push(a, b, c, b, d, c);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    const mat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.9,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.copy(origin).addScaledVector(normalizedDir, 1.4);
    this.group.add(mesh);

    // Resample 3D trajectory at ~0.7-voxel intervals for accurate voxel carving
    const sampleOffsets: THREE.Vector3[] = [];
    for (let i = 0; i < n - 1; i++) {
      const a = offsets3D[i];
      const b = offsets3D[i + 1];
      const segLen = a.distanceTo(b);
      const steps = Math.max(1, Math.ceil(segLen / 0.7));
      for (let s = 0; s < steps; s++) {
        sampleOffsets.push(a.clone().lerp(b, s / steps));
      }
    }
    sampleOffsets.push(offsets3D[n - 1].clone());

    const swipeChord = offsets3D[n - 1].clone().sub(offsets3D[0]);
    let cutNormal = this.bladeNormal(normalizedDir);
    if (swipeChord.lengthSq() > 1e-4) {
      const candidate = new THREE.Vector3().crossVectors(swipeChord, normalizedDir);
      if (candidate.lengthSq() > 1e-4) {
        cutNormal = candidate.normalize();
      }
    }

    this.swordWaves.push({
      mesh,
      material: mat,
      dir: normalizedDir,
      cutNormal,
      strokeId,
      sampleOffsets,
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
      isGrenade: false,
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
      isGrenade: true,
    });
  }

  private detonateAt(center: THREE.Vector3, radius = 2.6, isGrenade = false): void {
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
    this.addBurnZone(center, isGrenade ? 5.5 : 4.0);
    this.physics.affectDebrisInRadius(center, radius + 1.8, 5, isGrenade);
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
    this.physics.affectDebrisInRadius(origin.clone().addScaledVector(dir, 4), 4.2, 4, true);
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
      const prevPos = p.mesh.position.clone();
      p.mesh.position.addScaledVector(p.vel, dt);

      // Sweep the step segment so thin fragments cannot be tunneled through
      const stepVec = p.mesh.position.clone().sub(prevPos);
      const stepLen = stepVec.length();
      const debris =
        stepLen > 0 ? this.physics.raycastDebris(prevPos, stepVec.multiplyScalar(1 / stepLen), stepLen) : null;
      if (debris) {
        p.mesh.position.copy(debris.point);
      }

      const gx = Math.round(p.mesh.position.x);
      const gy = Math.round(p.mesh.position.y);
      const gz = Math.round(p.mesh.position.z);

      const hitGround = this.terrain.hasVoxel(gx, gy, gz) || p.mesh.position.y <= 0.5;
      if (debris || hitGround || p.life <= 0) {
        const impactPos = p.mesh.position.clone();
        this.group.remove(p.mesh);
        this.projectiles.splice(i, 1);
        if (debris) {
          this.spawnImpactDecal(impactPos, debris.normal, p.isGrenade ? 1.05 : 0.8, debris.entry.root);
          this.physics.igniteDebris(debris.entry, 5);
          if (p.isGrenade) {
            this.physics.meltDebris(debris.entry);
          } else {
            this.physics.splitDebris(
              debris.entry,
              impactPos,
              this.bladeNormal(p.vel.clone().normalize()),
              p.vel.clone().multiplyScalar(0.25)
            );
          }
        } else if (hitGround) {
          const hitNormal = p.vel.lengthSq() > 1e-4 ? p.vel.clone().normalize().negate() : new THREE.Vector3(0, 1, 0);
          this.spawnImpactDecal(impactPos, hitNormal, p.isGrenade ? 1.2 : 0.9);
        }
        this.detonateAt(impactPos, p.blastRadius, p.isGrenade);
      }
    }

    // Update long-range sword waves
    for (let i = this.swordWaves.length - 1; i >= 0; i--) {
      const wave = this.swordWaves[i];
      const stepDist = wave.speed * dt;
      wave.mesh.position.addScaledVector(wave.dir, stepDist);
      wave.remainingDist -= stepDist;

      const toRemove = new Set<string>();
      // First falling fragment touched by the blade this frame (at most one split per frame)
      let struck: { entry: DynamicBody; point: THREE.Vector3 } | null = null;
      for (const offset of wave.sampleOffsets) {
        const sampleX = wave.mesh.position.x + offset.x;
        const sampleY = wave.mesh.position.y + offset.y;
        const sampleZ = wave.mesh.position.z + offset.z;
        const gx = Math.round(sampleX);
        const gy = Math.round(sampleY);
        const gz = Math.round(sampleZ);
        if (this.terrain.hasVoxel(gx, gy, gz)) {
          toRemove.add(voxelKey(gx, gy, gz));
        }
        if (!struck) {
          const samplePoint = new THREE.Vector3(sampleX, sampleY, sampleZ);
          const entry = this.physics.debrisAt(samplePoint);
          if (entry) struck = { entry, point: samplePoint };
        }
      }

      if (struck) {
        this.physics.splitDebris(
          struck.entry,
          struck.point,
          wave.cutNormal,
          wave.dir.clone().multiplyScalar(3),
          wave.strokeId
        );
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

    // Cool down persistent decals from glowing hot to dark charred scars
    for (const d of this.decals) {
      if (d.age < DECAL_COOL_SECONDS) {
        d.age += dt;
        const t = Math.min(1, d.age / DECAL_COOL_SECONDS);
        d.material.color.lerpColors(d.hotColor, d.coolColor, t);
      }
    }

    // Update static burn zones (emit fire + smoke)
    for (let i = this.burnZones.length - 1; i >= 0; i--) {
      const bz = this.burnZones[i];
      bz.remaining -= dt;
      if (bz.remaining <= 0) {
        this.burnZones.splice(i, 1);
        continue;
      }
      bz.emitAccum += dt;
      if (bz.emitAccum >= 0.09) {
        bz.emitAccum = 0;
        this.spawnFireParticle(bz.position, Math.random() < 0.62 ? 'fire' : 'smoke');
      }
    }

    // Emit fire/smoke from burning or melting debris, and spawn slag puddle once when melting begins
    this.debrisEmitAccum += dt;
    if (this.debrisEmitAccum >= 0.1) {
      this.debrisEmitAccum = 0;
      for (const sample of this.physics.getBurningSamples()) {
        this.spawnFireParticle(sample.position, Math.random() < 0.55 ? 'fire' : 'smoke');
        if (sample.isMelting && !sample.entry.slagSpawned) {
          sample.entry.slagSpawned = true;
          this.spawnSlagDecal(sample.position);
        }
      }
    }

    // Update fire & smoke particles
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const pt = this.particles[i];
      pt.age += dt;
      const ratio = pt.age / pt.maxLife;
      if (ratio >= 1) {
        this.group.remove(pt.mesh);
        pt.material.dispose();
        this.particles.splice(i, 1);
        continue;
      }
      pt.mesh.position.addScaledVector(pt.vel, dt);
      if (pt.kind === 'fire') {
        pt.mesh.scale.setScalar(Math.max(0.15, 1.2 * (1 - ratio)));
        pt.material.opacity = (1 - ratio) * 0.92;
      } else {
        pt.mesh.scale.setScalar(1 + ratio * 1.4);
        pt.material.opacity = (1 - ratio) * 0.55;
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
    for (const d of this.decals) {
      d.parent.remove(d.mesh);
      d.material.dispose();
    }
    this.decals = [];
    for (const pt of this.particles) {
      this.group.remove(pt.mesh);
      pt.material.dispose();
    }
    this.particles = [];
    this.burnZones = [];
    this.cameraShake = 0;
  }

  public dispose(): void {
    this.clear();
    this.missileGeo.dispose();
    this.missileMat.dispose();
    this.grenadeGeo.dispose();
    this.grenadeMat.dispose();
    this.decalGeo.dispose();
    this.roundDecalGeo.dispose();
    this.particleGeo.dispose();
    this.decalTex.dispose();
    this.bulletHoleTex.dispose();
    this.slagTex.dispose();
  }
}
