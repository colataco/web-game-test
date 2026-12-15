import * as RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { ConvexGeometry } from 'three/examples/jsm/geometries/ConvexGeometry.js';
import type { BlockType } from './osm/types';
import type { VoxelTerrain } from './VoxelTerrain';

export interface PhysicsCell {
  x: number;
  y: number;
  z: number;
  type: BlockType;
}

export interface CutPlane {
  /** Unit normal in the shard's coordinate frame. */
  normal: THREE.Vector3;
  /** Plane offset: normal.dot(v) = offset. */
  offset: number;
}

export interface ShardHull {
  vertices: THREE.Vector3[];
  type: BlockType;
  cutPlanes: CutPlane[];
}

export interface DynamicBody {
  handle: number;
  body: RAPIER.RigidBody;
  root: THREE.Group;
  meshes: THREE.Mesh[];
  /** Convex sub-hulls in the body's local frame. */
  shards: ShardHull[];
  age: number;
  maxLife: number;
  splitCount: number;
  lastCutStrokeId: number;
  burnTimer: number;
  /** -1 when not melting; 0..1 while melting down. */
  meltProgress: number;
  /** Per-body cloned materials used only while melting so shared terrain materials stay untouched. */
  meltMaterials: THREE.MeshLambertMaterial[];
  slagSpawned: boolean;
}

/** Infinite world-space plane used to flatten a detached group along a blade cut. */
export interface BladePlane {
  point: THREE.Vector3;
  normal: THREE.Vector3;
}

export interface DebrisHit {
  entry: DynamicBody;
  point: THREE.Vector3;
  normal: THREE.Vector3;
  distance: number;
}

export interface BurningDebrisSample {
  entry: DynamicBody;
  position: THREE.Vector3;
  isMelting: boolean;
}

const FIXED_DT = 1 / 60;
const MAX_SUBSTEPS = 4;
const GRAVITY_Y = -20;
const MAX_DYNAMIC_BODIES = 150;
const RAY_MAX_TOI = 200;
const FADE_OUT_SECONDS = 0.4;
const SHARD_JITTER = 0.14;
const MAX_SPLIT_COUNT = 4;
const MIN_SLICE_THICKNESS = 0.15;
const SPLIT_SEPARATION = 1.15;
const MIN_FRAGMENT_LIFE = 8;
const MELT_DURATION_SECONDS = 2.6;
const PLANE_EPS = 1e-4;
const CAP_COPLANAR_EPS = 0.02;
const MOLTEN_COLOR = new THREE.Color(0xff5a1f);
const MOLTEN_EMISSIVE = new THREE.Color(0xd93800);

interface ColumnBody {
  collider: RAPIER.Collider;
  top: number;
}

interface Box {
  cx: number;
  cy: number;
  cz: number;
  hx: number;
  hy: number;
  hz: number;
  type: BlockType;
}

let rapierReady: Promise<void> | null = null;

function ensureRapierReady(): Promise<void> {
  if (!rapierReady) {
    rapierReady = RAPIER.init();
  }
  return rapierReady;
}

function hash01(a: number, b: number, c: number, d: number): number {
  const s = Math.sin(a * 127.1 + b * 311.7 + c * 74.7 + d * 19.19) * 43758.5453;
  return s - Math.floor(s);
}

/**
 * Greedy merge of cells into axis-aligned boxes along X, within each (y, z, type) row.
 */
function mergeCellsIntoBoxes(cells: readonly PhysicsCell[]): Box[] {
  const rows = new Map<string, PhysicsCell[]>();
  for (const c of cells) {
    const rowKey = `${c.y.toFixed(2)}|${c.z.toFixed(2)}|${c.type}`;
    let row = rows.get(rowKey);
    if (!row) {
      row = [];
      rows.set(rowKey, row);
    }
    row.push(c);
  }

  const boxes: Box[] = [];
  for (const row of rows.values()) {
    row.sort((a, b) => a.x - b.x);
    let start = 0;
    for (let i = 1; i <= row.length; i++) {
      const ends = i === row.length || Math.abs(row[i].x - (row[i - 1].x + 1)) > 0.01;
      if (!ends) continue;
      const x0 = row[start].x;
      const x1 = row[i - 1].x;
      const len = x1 - x0 + 1;
      boxes.push({
        cx: (x0 + x1) / 2,
        cy: row[start].y,
        cz: row[start].z,
        hx: len / 2,
        hy: 0.5,
        hz: 0.5,
        type: row[start].type,
      });
      start = i;
    }
  }
  return boxes;
}

/** Eight box corners with subtle deterministic jitter for organic fractured edges. */
function boxToShardVertices(box: Box): THREE.Vector3[] {
  const verts: THREE.Vector3[] = [];
  let k = 0;
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const seedX = box.cx * 10 + k;
        const seedY = box.cy * 10 + k;
        const seedZ = box.cz * 10 + k;
        const jx = (hash01(seedX, seedY, seedZ, 1) - 0.5) * 2 * SHARD_JITTER;
        const jy = (hash01(seedX, seedY, seedZ, 2) - 0.5) * 2 * SHARD_JITTER;
        const jz = (hash01(seedX, seedY, seedZ, 3) - 0.5) * 2 * SHARD_JITTER;
        verts.push(
          new THREE.Vector3(
            box.cx + sx * box.hx + jx,
            box.cy + sy * box.hy + jy,
            box.cz + sz * box.hz + jz
          )
        );
        k++;
      }
    }
  }
  return verts;
}

function dedupeVertices(points: readonly THREE.Vector3[], tol = 1e-3): THREE.Vector3[] {
  const tolSq = tol * tol;
  const out: THREE.Vector3[] = [];
  for (const p of points) {
    let dup = false;
    for (const q of out) {
      if (p.distanceToSquared(q) <= tolSq) {
        dup = true;
        break;
      }
    }
    if (!dup) out.push(p.clone());
  }
  return out;
}

/**
 * Splits a convex hull's vertex cloud by the plane (planePoint, planeNormal).
 * Returns null for a side if it has fewer than 4 vertices or is thinner than MIN_SLICE_THICKNESS.
 */
function clipConvexHull(
  vertices: readonly THREE.Vector3[],
  planePoint: THREE.Vector3,
  planeNormal: THREE.Vector3
): { front: THREE.Vector3[] | null; back: THREE.Vector3[] | null } {
  const dists = vertices.map((v) => v.clone().sub(planePoint).dot(planeNormal));
  let maxPos = -Infinity;
  let minNeg = Infinity;
  const frontRaw: THREE.Vector3[] = [];
  const backRaw: THREE.Vector3[] = [];

  for (let i = 0; i < vertices.length; i++) {
    const d = dists[i];
    if (d > maxPos) maxPos = d;
    if (d < minNeg) minNeg = d;
    if (d >= -PLANE_EPS) frontRaw.push(vertices[i]);
    if (d <= PLANE_EPS) backRaw.push(vertices[i]);
  }

  for (let i = 0; i < vertices.length; i++) {
    for (let j = i + 1; j < vertices.length; j++) {
      const di = dists[i];
      const dj = dists[j];
      if ((di > PLANE_EPS && dj < -PLANE_EPS) || (di < -PLANE_EPS && dj > PLANE_EPS)) {
        const t = di / (di - dj);
        const inter = vertices[i].clone().lerp(vertices[j], t);
        frontRaw.push(inter);
        backRaw.push(inter);
      }
    }
  }

  const front = maxPos >= MIN_SLICE_THICKNESS ? dedupeVertices(frontRaw) : [];
  const back = -minNeg >= MIN_SLICE_THICKNESS ? dedupeVertices(backRaw) : [];

  return {
    front: front.length >= 4 ? front : null,
    back: back.length >= 4 ? back : null,
  };
}

/**
 * Flattens shards that straddle a blade plane. The side holding most of the group is kept, so a
 * detached piece (for example a tree top) ends with a planar cut face. Shards fully on one side are untouched.
 */
function clipShardsToPlane(shards: readonly ShardHull[], plane: BladePlane): ShardHull[] {
  const n = plane.normal.clone().normalize();
  const offset = n.dot(plane.point);

  let votes = 0;
  for (const s of shards) {
    const c = new THREE.Vector3();
    for (const v of s.vertices) c.add(v);
    c.multiplyScalar(1 / Math.max(1, s.vertices.length));
    votes += Math.sign(n.dot(c) - offset);
  }
  const keepSign = votes >= 0 ? 1 : -1;

  const out: ShardHull[] = [];
  for (const s of shards) {
    let minD = Infinity;
    let maxD = -Infinity;
    for (const v of s.vertices) {
      const d = n.dot(v) - offset;
      if (d < minD) minD = d;
      if (d > maxD) maxD = d;
    }

    if (minD < -PLANE_EPS && maxD > PLANE_EPS) {
      const clipped = clipConvexHull(s.vertices, plane.point, n);
      const kept = keepSign > 0 ? clipped.front : clipped.back;
      if (kept) {
        out.push({
          type: s.type,
          vertices: kept,
          cutPlanes: [...s.cutPlanes, { normal: n.clone(), offset }],
        });
        continue;
      }
    }
    out.push(s);
  }
  return out;
}

/** Builds an orthonormal (uAxis, vAxis) basis on a cut plane for undistorted planar UV mapping. */
function planeBasis(normal: THREE.Vector3): { uAxis: THREE.Vector3; vAxis: THREE.Vector3 } {
  const ref = Math.abs(normal.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const uAxis = new THREE.Vector3().crossVectors(ref, normal).normalize();
  const vAxis = new THREE.Vector3().crossVectors(normal, uAxis).normalize();
  return { uAxis, vAxis };
}

/**
 * Builds dual-material meshes (one per BlockType):
 * - Group 0: outer voxel skin (`terrain.getMaterial(type)`)
 * - Group 1: flat cut cap faces (`terrain.getCutCapMaterial(type)`) with planar UV
 */
function buildDualMaterialShardMeshes(shards: readonly ShardHull[], terrain: VoxelTerrain): THREE.Mesh[] {
  interface Bucket {
    outerPos: number[];
    outerNor: number[];
    outerUv: number[];
    capPos: number[];
    capNor: number[];
    capUv: number[];
  }
  const buckets = new Map<BlockType, Bucket>();

  const v0 = new THREE.Vector3();
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const faceNormal = new THREE.Vector3();

  for (const shard of shards) {
    if (shard.vertices.length < 4) continue;
    const geo = new ConvexGeometry(shard.vertices);
    let bucket = buckets.get(shard.type);
    if (!bucket) {
      bucket = { outerPos: [], outerNor: [], outerUv: [], capPos: [], capNor: [], capUv: [] };
      buckets.set(shard.type, bucket);
    }

    const posAttr = geo.getAttribute('position');
    const norAttr = geo.getAttribute('normal');
    const uvAttr = geo.getAttribute('uv');

    for (let i = 0; i + 2 < posAttr.count; i += 3) {
      v0.fromBufferAttribute(posAttr, i);
      v1.fromBufferAttribute(posAttr, i + 1);
      v2.fromBufferAttribute(posAttr, i + 2);
      e1.subVectors(v1, v0);
      e2.subVectors(v2, v0);
      faceNormal.crossVectors(e1, e2).normalize();

      let matchedPlane: CutPlane | null = null;
      for (const cp of shard.cutPlanes) {
        if (
          Math.abs(faceNormal.dot(cp.normal)) > 0.92 &&
          Math.abs(cp.normal.dot(v0) - cp.offset) < CAP_COPLANAR_EPS &&
          Math.abs(cp.normal.dot(v1) - cp.offset) < CAP_COPLANAR_EPS &&
          Math.abs(cp.normal.dot(v2) - cp.offset) < CAP_COPLANAR_EPS
        ) {
          matchedPlane = cp;
          break;
        }
      }

      if (matchedPlane) {
        const { uAxis, vAxis } = planeBasis(matchedPlane.normal);
        for (const v of [v0, v1, v2]) {
          bucket.capPos.push(v.x, v.y, v.z);
          bucket.capNor.push(faceNormal.x, faceNormal.y, faceNormal.z);
          bucket.capUv.push(v.dot(uAxis) * 0.5 + 0.5, v.dot(vAxis) * 0.5 + 0.5);
        }
      } else {
        for (let k = 0; k < 3; k++) {
          const idx = i + k;
          bucket.outerPos.push(posAttr.getX(idx), posAttr.getY(idx), posAttr.getZ(idx));
          bucket.outerNor.push(norAttr.getX(idx), norAttr.getY(idx), norAttr.getZ(idx));
          bucket.outerUv.push(uvAttr.getX(idx), uvAttr.getY(idx));
        }
      }
    }
    geo.dispose();
  }

  const meshes: THREE.Mesh[] = [];
  for (const [type, b] of buckets) {
    const outerCount = b.outerPos.length / 3;
    const capCount = b.capPos.length / 3;
    if (outerCount + capCount === 0) continue;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([...b.outerPos, ...b.capPos], 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute([...b.outerNor, ...b.capNor], 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute([...b.outerUv, ...b.capUv], 2));

    if (outerCount > 0) geo.addGroup(0, outerCount, 0);
    if (capCount > 0) geo.addGroup(outerCount, capCount, 1);

    const mesh = new THREE.Mesh(geo, [terrain.getMaterial(type), terrain.getCutCapMaterial(type)]);
    meshes.push(mesh);
  }
  return meshes;
}

export class VoxelPhysics {
  public readonly group = new THREE.Group();

  private world: RAPIER.World;
  private terrain: VoxelTerrain;
  private columns = new Map<string, ColumnBody>();
  private bodies: DynamicBody[] = [];
  private bodyMap = new Map<number, DynamicBody>();
  private accumulator = 0;

  private constructor(terrain: VoxelTerrain) {
    this.terrain = terrain;
    this.world = new RAPIER.World({ x: 0, y: GRAVITY_Y, z: 0 });
    this.world.timestep = FIXED_DT;
    this.syncAllColumns();
  }

  public static async create(terrain: VoxelTerrain): Promise<VoxelPhysics> {
    await ensureRapierReady();
    return new VoxelPhysics(terrain);
  }

  /** Static terrain collision: one column collider per (x, z), from the bottom up to the top voxel. */
  public refreshColumns(columns: Iterable<readonly [number, number]>): void {
    for (const [x, z] of columns) {
      const key = `${x},${z}`;
      const top = this.terrain.getColumnTop(x, z);
      const existing = this.columns.get(key);

      if (top === null) {
        if (existing) {
          this.world.removeCollider(existing.collider, true);
          this.columns.delete(key);
        }
        continue;
      }
      if (existing && existing.top === top) continue;
      if (existing) this.world.removeCollider(existing.collider, true);

      const collider = this.world.createCollider(
        RAPIER.ColliderDesc.cuboid(0.5, (top + 1) / 2, 0.5)
          .setTranslation(x, top / 2, z)
          .setFriction(0.8)
          .setRestitution(0.05)
      );
      this.columns.set(key, { collider, top });
    }
  }

  public removeColumns(columns: Iterable<readonly [number, number]>): void {
    for (const [x, z] of columns) {
      const key = `${x},${z}`;
      const existing = this.columns.get(key);
      if (existing) {
        this.world.removeCollider(existing.collider, true);
        this.columns.delete(key);
      }
    }
  }

  public syncAllColumns(): void {
    for (const col of this.columns.values()) {
      this.world.removeCollider(col.collider, true);
    }
    this.columns.clear();
    this.refreshColumns(this.terrain.getColumnCoords());
  }

  /**
   * Spawns a falling rigid body made of compound convex shards from voxel cells.
   * When cutPlane is given, straddling shards are flattened along it so the cut face is planar.
   */
  public spawnGroup(
    cells: readonly PhysicsCell[],
    linvel: THREE.Vector3,
    angvel: THREE.Vector3,
    maxLife: number,
    rotation?: THREE.Quaternion,
    cutPlane?: BladePlane
  ): void {
    if (cells.length === 0) return;
    const boxes = mergeCellsIntoBoxes(cells);
    let worldShards: ShardHull[] = boxes.map((box) => ({
      vertices: boxToShardVertices(box),
      type: box.type,
      cutPlanes: [],
    }));
    if (cutPlane) {
      worldShards = clipShardsToPlane(worldShards, cutPlane);
    }
    this.spawnFromWorldShards(worldShards, linvel, angvel, maxLife, rotation, 0, -1);
  }

  private spawnFromWorldShards(
    worldShards: readonly ShardHull[],
    linvel: THREE.Vector3,
    angvel: THREE.Vector3,
    maxLife: number,
    rotation?: THREE.Quaternion,
    splitCount = 0,
    lastCutStrokeId = -1
  ): void {
    if (worldShards.length === 0) return;

    const centroid = new THREE.Vector3();
    let vertCount = 0;
    for (const shard of worldShards) {
      for (const v of shard.vertices) {
        centroid.add(v);
        vertCount++;
      }
    }
    if (vertCount === 0) return;
    centroid.multiplyScalar(1 / vertCount);

    const q = rotation ? rotation.clone() : new THREE.Quaternion();
    const qInv = q.clone().invert();

    const localShards: ShardHull[] = worldShards.map((shard) => ({
      type: shard.type,
      vertices: shard.vertices.map((v) => v.clone().sub(centroid).applyQuaternion(qInv)),
      cutPlanes: shard.cutPlanes.map((cp) => {
        const localNormal = cp.normal.clone().applyQuaternion(qInv).normalize();
        const worldPoint = cp.normal.clone().multiplyScalar(cp.offset);
        const localPoint = worldPoint.sub(centroid).applyQuaternion(qInv);
        return { normal: localNormal, offset: localNormal.dot(localPoint) };
      }),
    }));

    const body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(centroid.x, centroid.y, centroid.z)
        .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
        .setLinvel(linvel.x, linvel.y, linvel.z)
        .setAngvel({ x: angvel.x, y: angvel.y, z: angvel.z })
        .setCanSleep(true)
    );

    let createdColliders = 0;
    for (const shard of localShards) {
      const pts = new Float32Array(shard.vertices.length * 3);
      for (let i = 0; i < shard.vertices.length; i++) {
        pts[i * 3] = shard.vertices[i].x;
        pts[i * 3 + 1] = shard.vertices[i].y;
        pts[i * 3 + 2] = shard.vertices[i].z;
      }
      const hull = RAPIER.ColliderDesc.convexHull(pts);
      if (hull) {
        this.world.createCollider(
          hull.setFriction(0.8).setRestitution(0.05).setDensity(1.0),
          body
        );
        createdColliders++;
      }
    }

    if (createdColliders === 0) {
      this.world.removeRigidBody(body);
      return;
    }

    const root = new THREE.Group();
    root.position.copy(centroid);
    root.quaternion.copy(q);

    const meshes = buildDualMaterialShardMeshes(localShards, this.terrain);
    for (const mesh of meshes) {
      root.add(mesh);
    }

    this.group.add(root);
    const entry: DynamicBody = {
      handle: body.handle,
      body,
      root,
      meshes,
      shards: localShards,
      age: 0,
      maxLife,
      splitCount,
      lastCutStrokeId,
      burnTimer: 0,
      meltProgress: -1,
      meltMaterials: [],
      slagSpawned: false,
    };
    this.bodies.push(entry);
    this.bodyMap.set(entry.handle, entry);

    while (this.bodies.length > MAX_DYNAMIC_BODIES) {
      this.removeBodyAt(0);
    }
  }

  public getSurfaceY(x: number, z: number, fromY: number): number | null {
    const ray = new RAPIER.Ray({ x, y: fromY, z }, { x: 0, y: -1, z: 0 });
    const hit = this.world.castRay(ray, RAY_MAX_TOI, true);
    if (!hit || hit.timeOfImpact <= 1e-4) return null;
    return fromY - hit.timeOfImpact;
  }

  public raycastDebris(origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number): DebrisHit | null {
    if (this.bodies.length === 0) return null;
    const ray = new RAPIER.Ray(
      { x: origin.x, y: origin.y, z: origin.z },
      { x: dir.x, y: dir.y, z: dir.z }
    );
    const hit = this.world.castRayAndGetNormal(
      ray,
      maxDist,
      true,
      undefined,
      undefined,
      undefined,
      undefined,
      (collider) => this.isDebrisCollider(collider)
    );
    if (!hit) return null;

    const parent = hit.collider.parent();
    const entry = parent ? this.bodyMap.get(parent.handle) : undefined;
    if (!entry) return null;

    return {
      entry,
      point: origin.clone().addScaledVector(dir, hit.timeOfImpact),
      normal: new THREE.Vector3(hit.normal.x, hit.normal.y, hit.normal.z),
      distance: hit.timeOfImpact,
    };
  }

  public debrisAt(point: THREE.Vector3): DynamicBody | null {
    if (this.bodies.length === 0) return null;
    const result: { entry: DynamicBody | null } = { entry: null };
    this.world.intersectionsWithPoint(
      { x: point.x, y: point.y, z: point.z },
      (collider) => {
        const parent = collider.parent();
        const entry = parent ? this.bodyMap.get(parent.handle) : undefined;
        if (entry) {
          result.entry = entry;
          return false;
        }
        return true;
      },
      undefined,
      undefined,
      undefined,
      undefined,
      (collider) => this.isDebrisCollider(collider)
    );
    return result.entry;
  }

  /**
   * Fruit-Ninja style compound convex-hull plane slice.
   * Each sub-hull is clipped cleanly by the plane; thin/degenerate slices only apply impulse.
   */
  public splitDebris(
    entry: DynamicBody,
    point: THREE.Vector3,
    normal: THREE.Vector3,
    impulse: THREE.Vector3,
    strokeId = -1
  ): boolean {
    if (strokeId >= 0 && entry.lastCutStrokeId === strokeId) return false;

    const remaining = Math.max(MIN_FRAGMENT_LIFE, entry.maxLife - entry.age);
    entry.age = 0;

    if (entry.splitCount >= MAX_SPLIT_COUNT) {
      entry.body.applyImpulse({ x: impulse.x, y: impulse.y, z: impulse.z }, true);
      entry.lastCutStrokeId = strokeId;
      return false;
    }

    const t = entry.body.translation();
    const r = entry.body.rotation();
    const q = new THREE.Quaternion(r.x, r.y, r.z, r.w);
    const qInv = q.clone().invert();
    const origin = new THREE.Vector3(t.x, t.y, t.z);

    const unitNormal = normal.clone().normalize();
    const localPoint = point.clone().sub(origin).applyQuaternion(qInv);
    const localNormal = unitNormal.clone().applyQuaternion(qInv).normalize();
    const localOffset = localNormal.dot(localPoint);

    const frontLocal: ShardHull[] = [];
    const backLocal: ShardHull[] = [];

    for (const shard of entry.shards) {
      let minD = Infinity;
      let maxD = -Infinity;
      for (const v of shard.vertices) {
        const d = localNormal.dot(v) - localOffset;
        if (d < minD) minD = d;
        if (d > maxD) maxD = d;
      }

      if (minD >= -PLANE_EPS) {
        frontLocal.push(shard);
      } else if (maxD <= PLANE_EPS) {
        backLocal.push(shard);
      } else {
        const clipped = clipConvexHull(shard.vertices, localPoint, localNormal);
        if (clipped.front && clipped.back) {
          frontLocal.push({
            type: shard.type,
            vertices: clipped.front,
            cutPlanes: [...shard.cutPlanes, { normal: localNormal.clone().negate(), offset: -localOffset }],
          });
          backLocal.push({
            type: shard.type,
            vertices: clipped.back,
            cutPlanes: [...shard.cutPlanes, { normal: localNormal.clone(), offset: localOffset }],
          });
        } else if (clipped.front) {
          frontLocal.push(shard);
        } else if (clipped.back) {
          backLocal.push(shard);
        }
      }
    }

    if (frontLocal.length === 0 || backLocal.length === 0) {
      entry.body.applyImpulse({ x: impulse.x, y: impulse.y, z: impulse.z }, true);
      entry.lastCutStrokeId = strokeId;
      return false;
    }

    const toWorld = (list: ShardHull[]): ShardHull[] =>
      list.map((s) => ({
        type: s.type,
        vertices: s.vertices.map((v) => v.clone().applyQuaternion(q).add(origin)),
        cutPlanes: s.cutPlanes.map((cp) => {
          const wn = cp.normal.clone().applyQuaternion(q).normalize();
          const wp = cp.normal.clone().multiplyScalar(cp.offset).applyQuaternion(q).add(origin);
          return { normal: wn, offset: wn.dot(wp) };
        }),
      }));

    const lin = entry.body.linvel();
    const ang = entry.body.angvel();
    const linVec = new THREE.Vector3(lin.x, lin.y, lin.z);
    const angVec = new THREE.Vector3(ang.x, ang.y, ang.z);
    const nextSplit = entry.splitCount + 1;

    const index = this.bodies.indexOf(entry);
    if (index >= 0) this.removeBodyAt(index);

    const spinAxis = planeBasis(unitNormal).uAxis;
    const linFront = linVec
      .clone()
      .addScaledVector(unitNormal, SPLIT_SEPARATION)
      .addScaledVector(impulse, 0.35);
    const linBack = linVec
      .clone()
      .addScaledVector(unitNormal, -SPLIT_SEPARATION)
      .addScaledVector(impulse, 0.35);
    const angFront = angVec.clone().addScaledVector(spinAxis, 1.4);
    const angBack = angVec.clone().addScaledVector(spinAxis, -1.4);

    this.spawnFromWorldShards(toWorld(frontLocal), linFront, angFront, remaining, q, nextSplit, strokeId);
    this.spawnFromWorldShards(toWorld(backLocal), linBack, angBack, remaining, q, nextSplit, strokeId);
    return true;
  }

  public igniteDebris(entry: DynamicBody, seconds = 5): void {
    entry.burnTimer = Math.max(entry.burnTimer, seconds);
    entry.age = Math.min(entry.age, Math.max(0, entry.maxLife - seconds - 1));
  }

  public meltDebris(entry: DynamicBody): void {
    if (entry.meltProgress >= 0) return;
    entry.meltProgress = 0;
    entry.burnTimer = Math.max(entry.burnTimer, MELT_DURATION_SECONDS);
    // Clone materials per-body so molten tinting never mutates shared terrain materials
    for (const mesh of entry.meshes) {
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const cloned = mats.map((m) => (m as THREE.MeshLambertMaterial).clone());
      entry.meltMaterials.push(...cloned);
      mesh.material = cloned.length === 1 ? cloned[0] : cloned;
    }
  }

  /** Ignites (and optionally melts) all dynamic bodies within radius of center. */
  public affectDebrisInRadius(
    center: THREE.Vector3,
    radius: number,
    burnSeconds = 5,
    melt = false
  ): void {
    const rSq = radius * radius;
    for (const entry of this.bodies) {
      const t = entry.body.translation();
      const dx = t.x - center.x;
      const dy = t.y - center.y;
      const dz = t.z - center.z;
      if (dx * dx + dy * dy + dz * dz <= rSq) {
        if (burnSeconds > 0) this.igniteDebris(entry, burnSeconds);
        if (melt) this.meltDebris(entry);
      }
    }
  }

  /** Returns active burning or melting debris positions for fire/smoke particles and slag decals. */
  public getBurningSamples(): BurningDebrisSample[] {
    const out: BurningDebrisSample[] = [];
    for (const entry of this.bodies) {
      if (entry.burnTimer > 0 || entry.meltProgress >= 0) {
        const t = entry.body.translation();
        out.push({
          entry,
          position: new THREE.Vector3(t.x, t.y, t.z),
          isMelting: entry.meltProgress >= 0,
        });
      }
    }
    return out;
  }

  public step(dt: number): void {
    this.accumulator += Math.min(dt, 0.1);
    let steps = 0;
    while (this.accumulator >= FIXED_DT && steps < MAX_SUBSTEPS) {
      this.world.step();
      this.accumulator -= FIXED_DT;
      steps++;
    }
    if (steps === MAX_SUBSTEPS) this.accumulator = 0;

    for (let i = this.bodies.length - 1; i >= 0; i--) {
      const entry = this.bodies[i];
      entry.age += dt;
      if (entry.burnTimer > 0) {
        entry.burnTimer = Math.max(0, entry.burnTimer - dt);
      }

      if (entry.meltProgress >= 0) {
        entry.meltProgress += dt / MELT_DURATION_SECONDS;
        if (entry.meltProgress >= 1) {
          this.removeBodyAt(i);
          continue;
        }
      } else if (entry.age >= entry.maxLife) {
        this.removeBodyAt(i);
        continue;
      }

      const t = entry.body.translation();
      const r = entry.body.rotation();
      entry.root.position.set(t.x, t.y, t.z);
      entry.root.quaternion.set(r.x, r.y, r.z, r.w);

      if (entry.meltProgress >= 0) {
        const p = entry.meltProgress;
        entry.root.scale.set(1 + p * 0.45, Math.max(0.12, 1 - p * 0.88), 1 + p * 0.45);
        for (const mat of entry.meltMaterials) {
          mat.color.lerp(MOLTEN_COLOR, Math.min(1, dt * 2.4));
          mat.emissive.lerp(MOLTEN_EMISSIVE, Math.min(1, dt * 2.4));
        }
      } else {
        const remaining = entry.maxLife - entry.age;
        entry.root.scale.setScalar(
          remaining < FADE_OUT_SECONDS ? Math.max(0.05, remaining / FADE_OUT_SECONDS) : 1
        );
      }
    }
  }

  public getBodyCount(): number {
    return this.bodies.length;
  }

  public reset(): void {
    this.clearDynamic();
    this.syncAllColumns();
  }

  public dispose(): void {
    this.clearDynamic();
    for (const col of this.columns.values()) {
      this.world.removeCollider(col.collider, true);
    }
    this.columns.clear();
    this.world.free();
  }

  private isDebrisCollider(collider: RAPIER.Collider): boolean {
    const parent = collider.parent();
    return parent !== null && this.bodyMap.has(parent.handle);
  }

  private clearDynamic(): void {
    while (this.bodies.length > 0) {
      this.removeBodyAt(this.bodies.length - 1);
    }
  }

  private removeBodyAt(index: number): void {
    const [entry] = this.bodies.splice(index, 1);
    if (!entry) return;
    this.bodyMap.delete(entry.handle);
    this.world.removeRigidBody(entry.body);
    this.group.remove(entry.root);
    for (const mesh of entry.meshes) {
      mesh.geometry.dispose();
    }
    for (const mat of entry.meltMaterials) {
      mat.dispose();
    }
  }
}
