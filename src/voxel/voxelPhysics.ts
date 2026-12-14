import * as RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import type { BlockType } from './osm/types';
import type { VoxelTerrain } from './VoxelTerrain';

export interface PhysicsCell {
  x: number;
  y: number;
  z: number;
  type: BlockType;
}

const FIXED_DT = 1 / 60;
const MAX_SUBSTEPS = 4;
const GRAVITY_Y = -20;
const MAX_DYNAMIC_BODIES = 150;
const RAY_MAX_TOI = 200;
const FADE_OUT_SECONDS = 0.4;

interface DynamicBody {
  body: RAPIER.RigidBody;
  root: THREE.Group;
  meshes: THREE.InstancedMesh[];
  age: number;
  maxLife: number;
}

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
}

let rapierReady: Promise<void> | null = null;

function ensureRapierReady(): Promise<void> {
  if (!rapierReady) {
    rapierReady = RAPIER.init();
  }
  return rapierReady;
}

/** Merges consecutive cells along the X axis within each (y, z) row into boxes (simplified greedy meshing). */
function mergeCellsIntoBoxes(cells: readonly PhysicsCell[]): Box[] {
  const rows = new Map<string, number[]>();
  for (const c of cells) {
    const rowKey = `${c.y},${c.z}`;
    let row = rows.get(rowKey);
    if (!row) {
      row = [];
      rows.set(rowKey, row);
    }
    row.push(c.x);
  }

  const boxes: Box[] = [];
  for (const [rowKey, xs] of rows) {
    const [y, z] = rowKey.split(',').map(Number);
    xs.sort((a, b) => a - b);

    const pushRun = (x0: number, x1: number): void => {
      const len = x1 - x0 + 1;
      boxes.push({ cx: (x0 + x1) / 2, cy: y, cz: z, hx: len / 2, hy: 0.5, hz: 0.5 });
    };

    let runStart = xs[0];
    let prev = xs[0];
    for (let i = 1; i < xs.length; i++) {
      if (xs[i] === prev + 1) {
        prev = xs[i];
        continue;
      }
      pushRun(runStart, prev);
      runStart = xs[i];
      prev = xs[i];
    }
    pushRun(runStart, prev);
  }
  return boxes;
}

export class VoxelPhysics {
  public readonly group = new THREE.Group();

  private world: RAPIER.World;
  private terrain: VoxelTerrain;
  private columns = new Map<string, ColumnBody>();
  private bodies: DynamicBody[] = [];
  private accumulator = 0;
  private scratchMatrix = new THREE.Matrix4();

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

      // Spans y in [-0.5, top + 0.5]
      const collider = this.world.createCollider(
        RAPIER.ColliderDesc.cuboid(0.5, (top + 1) / 2, 0.5)
          .setTranslation(x, top / 2, z)
          .setFriction(0.8)
          .setRestitution(0.05)
      );
      this.columns.set(key, { collider, top });
    }
  }

  /** Removes static column colliders for unloaded chunks. */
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

  public spawnGroup(
    cells: readonly PhysicsCell[],
    linvel: THREE.Vector3,
    angvel: THREE.Vector3,
    maxLife: number
  ): void {
    if (cells.length === 0) return;

    let sx = 0;
    let sy = 0;
    let sz = 0;
    for (const c of cells) {
      sx += c.x;
      sy += c.y;
      sz += c.z;
    }
    const n = cells.length;
    const cx = sx / n;
    const cy = sy / n;
    const cz = sz / n;

    const body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(cx, cy, cz)
        .setLinvel(linvel.x, linvel.y, linvel.z)
        .setAngvel({ x: angvel.x, y: angvel.y, z: angvel.z })
        .setCanSleep(true)
    );

    for (const box of mergeCellsIntoBoxes(cells)) {
      const desc = RAPIER.ColliderDesc.cuboid(box.hx, box.hy, box.hz)
        .setTranslation(box.cx - cx, box.cy - cy, box.cz - cz)
        .setFriction(0.8)
        .setRestitution(0.05)
        .setDensity(1.0);
      this.world.createCollider(desc, body);
    }

    // Visual: one InstancedMesh per block type, positioned relative to the body center
    const root = new THREE.Group();
    const byType = new Map<BlockType, PhysicsCell[]>();
    for (const c of cells) {
      let list = byType.get(c.type);
      if (!list) {
        list = [];
        byType.set(c.type, list);
      }
      list.push(c);
    }

    const meshes: THREE.InstancedMesh[] = [];
    for (const [type, list] of byType) {
      const mesh = new THREE.InstancedMesh(
        this.terrain.cubeGeometry,
        this.terrain.getMaterial(type),
        list.length
      );
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        this.scratchMatrix.makeTranslation(c.x - cx, c.y - cy, c.z - cz);
        mesh.setMatrixAt(i, this.scratchMatrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
      root.add(mesh);
      meshes.push(mesh);
    }

    this.group.add(root);
    this.bodies.push({ body, root, meshes, age: 0, maxLife });

    while (this.bodies.length > MAX_DYNAMIC_BODIES) {
      this.removeBodyAt(0);
    }
  }

  /** Highest solid surface below fromY at (x, z), or null when nothing is hit. */
  public getSurfaceY(x: number, z: number, fromY: number): number | null {
    const ray = new RAPIER.Ray({ x, y: fromY, z }, { x: 0, y: -1, z: 0 });
    const hit = this.world.castRay(ray, RAY_MAX_TOI, true);
    if (!hit || hit.timeOfImpact <= 1e-4) return null;
    return fromY - hit.timeOfImpact;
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
      if (entry.age >= entry.maxLife) {
        this.removeBodyAt(i);
        continue;
      }
      const t = entry.body.translation();
      const r = entry.body.rotation();
      entry.root.position.set(t.x, t.y, t.z);
      entry.root.quaternion.set(r.x, r.y, r.z, r.w);

      const remaining = entry.maxLife - entry.age;
      entry.root.scale.setScalar(
        remaining < FADE_OUT_SECONDS ? Math.max(0.05, remaining / FADE_OUT_SECONDS) : 1
      );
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

  private clearDynamic(): void {
    while (this.bodies.length > 0) {
      this.removeBodyAt(this.bodies.length - 1);
    }
  }

  private removeBodyAt(index: number): void {
    const [entry] = this.bodies.splice(index, 1);
    if (!entry) return;
    this.world.removeRigidBody(entry.body);
    this.group.remove(entry.root);
    for (const mesh of entry.meshes) {
      mesh.dispose();
    }
  }
}
