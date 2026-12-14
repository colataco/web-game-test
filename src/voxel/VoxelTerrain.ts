import * as THREE from 'three';
import { deterministicRandom2D, fbm2D } from './noise2d';
import type { BlockType, VoxelMapData } from './osm/types';

export type { BlockType };

export interface VoxelCoord {
  x: number;
  y: number;
  z: number;
}

export interface VoxelHit {
  key: string;
  coord: VoxelCoord;
  type: BlockType;
  point: THREE.Vector3;
  normal: THREE.Vector3;
}

const BLOCK_TYPES: BlockType[] = [
  'grass',
  'dirt',
  'stone',
  'wood',
  'leaves',
  'road',
  'sidewalk',
  'building',
  'glass',
  'roof',
  'water',
];

const TRANSPARENT_TYPES = new Set<BlockType>(['glass', 'water', 'leaves']);

export const BLOCK_COLORS: Record<BlockType, number> = {
  grass: 0x56a846,
  dirt: 0x8b5e3c,
  stone: 0x7e8590,
  wood: 0x6f4b2a,
  leaves: 0x2f7d32,
  road: 0x333942,
  sidewalk: 0xb6bcc4,
  building: 0xd6cfc2,
  glass: 0x7dd3fc,
  roof: 0x525866,
  water: 0x2563eb,
};

const BLOCK_ACCENTS: Record<BlockType, number> = {
  grass: 0x6ec95b,
  dirt: 0x6e472c,
  stone: 0x9aa1ad,
  wood: 0x54361d,
  leaves: 0x3e9b42,
  road: 0x474f5c,
  sidewalk: 0xcbd1d9,
  building: 0xbdb5a6,
  glass: 0xe0f2fe,
  roof: 0x3f4552,
  water: 0x3b82f6,
};

export function voxelKey(x: number, y: number, z: number): string {
  return `${x},${y},${z}`;
}

export function parseVoxelKey(key: string): VoxelCoord {
  const [x, y, z] = key.split(',').map(Number);
  return { x, y, z };
}

function createVoxelTexture(baseHex: number, accentHex: number): THREE.CanvasTexture {
  const size = 16;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const base = new THREE.Color(baseHex);
    const accent = new THREE.Color(accentHex);
    ctx.fillStyle = `#${base.getHexString()}`;
    ctx.fillRect(0, 0, size, size);

    for (let py = 0; py < size; py++) {
      for (let px = 0; px < size; px++) {
        const r = deterministicRandom2D(px + baseHex, py + accentHex, 19);
        if (r > 0.72) {
          ctx.fillStyle = `#${accent.getHexString()}`;
          ctx.fillRect(px, py, 1, 1);
        } else if (r < 0.14) {
          ctx.fillStyle = 'rgba(0,0,0,0.14)';
          ctx.fillRect(px, py, 1, 1);
        }
      }
    }

    ctx.strokeStyle = 'rgba(0,0,0,0.12)';
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, 0.5, size - 1, size - 1);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export class VoxelTerrain {
  public halfSize = 16;
  public readonly group = new THREE.Group();

  private voxels = new Map<string, BlockType>();
  private meshes = new Map<BlockType, THREE.InstancedMesh>();
  private instanceKeys = new Map<BlockType, string[]>();
  private geometry: THREE.BoxGeometry;
  private materials = new Map<BlockType, THREE.MeshLambertMaterial>();
  private textures: THREE.CanvasTexture[] = [];
  private activeOsmMap: VoxelMapData | null = null;

  constructor() {
    this.geometry = new THREE.BoxGeometry(1, 1, 1);

    for (const type of BLOCK_TYPES) {
      const tex = createVoxelTexture(BLOCK_COLORS[type], BLOCK_ACCENTS[type]);
      this.textures.push(tex);
      const isTransparent = type === 'glass' || type === 'water';
      const mat = new THREE.MeshLambertMaterial({
        map: tex,
        transparent: isTransparent,
        opacity: type === 'glass' ? 0.72 : type === 'water' ? 0.82 : 1,
      });
      this.materials.set(type, mat);
    }

    this.generateProcedural();
  }

  public generateProcedural(): void {
    this.activeOsmMap = null;
    this.halfSize = 16;
    this.voxels.clear();

    const surfaceHeights = new Map<string, number>();

    for (let x = -this.halfSize; x < this.halfSize; x++) {
      for (let z = -this.halfSize; z < this.halfSize; z++) {
        const distFromSpawn = Math.hypot(x, z - 6);
        const rawNoise = fbm2D(x * 0.08, z * 0.08, 3);
        const hill = distFromSpawn < 3.5 ? 0 : rawNoise * 4.2;
        const height = Math.max(1, Math.min(9, Math.round(3 + hill)));
        surfaceHeights.set(`${x},${z}`, height);

        for (let y = 0; y <= height; y++) {
          let type: BlockType = 'stone';
          if (y === height) {
            type = height >= 7 ? 'stone' : 'grass';
          } else if (y >= height - 2) {
            type = 'dirt';
          }
          this.voxels.set(voxelKey(x, y, z), type);
        }
      }
    }

    for (let x = -this.halfSize + 3; x < this.halfSize - 3; x++) {
      for (let z = -this.halfSize + 3; z < this.halfSize - 3; z++) {
        const distFromSpawn = Math.hypot(x, z - 6);
        if (distFromSpawn < 4.5) continue;

        const r = deterministicRandom2D(x, z, 313);
        const groundY = surfaceHeights.get(`${x},${z}`) ?? 3;
        const topBlock = this.voxels.get(voxelKey(x, groundY, z));

        if (topBlock === 'grass' && r > 0.965) {
          this.placeTree(x, groundY + 1, z);
        } else if (r < 0.012) {
          this.placeRockOutcrop(x, groundY + 1, z);
        }
      }
    }

    const frontGroundY = surfaceHeights.get('0,0') ?? 3;
    this.placeTree(0, frontGroundY + 1, 0);

    this.rebuildMeshes();
  }

  public loadVoxelMap(map: VoxelMapData): void {
    this.activeOsmMap = map;
    this.halfSize = map.halfSize;
    this.voxels.clear();
    for (const [x, y, z, type] of map.voxels) {
      this.voxels.set(voxelKey(x, y, z), type);
    }
    this.rebuildMeshes();
  }

  private placeTree(baseX: number, baseY: number, baseZ: number): void {
    const trunkHeight = 4 + Math.floor(deterministicRandom2D(baseX, baseZ, 71) * 2);
    for (let dy = 0; dy < trunkHeight; dy++) {
      this.voxels.set(voxelKey(baseX, baseY + dy, baseZ), 'wood');
    }

    const crownStart = baseY + trunkHeight - 2;
    for (let dy = 0; dy <= 2; dy++) {
      const radius = dy === 2 ? 1 : 2;
      for (let dx = -radius; dx <= radius; dx++) {
        for (let dz = -radius; dz <= radius; dz++) {
          if (Math.abs(dx) === 2 && Math.abs(dz) === 2) continue;
          const k = voxelKey(baseX + dx, crownStart + dy, baseZ + dz);
          if (!this.voxels.has(k)) {
            this.voxels.set(k, 'leaves');
          }
        }
      }
    }
  }

  private placeRockOutcrop(baseX: number, baseY: number, baseZ: number): void {
    for (let dy = 0; dy < 3; dy++) {
      for (let dx = 0; dx <= 1; dx++) {
        for (let dz = 0; dz <= 1; dz++) {
          if (dy === 2 && (dx === 1 || dz === 1)) continue;
          this.voxels.set(voxelKey(baseX + dx, baseY + dy, baseZ + dz), 'stone');
        }
      }
    }
  }

  private isOpaqueAt(x: number, y: number, z: number): boolean {
    const t = this.voxels.get(voxelKey(x, y, z));
    if (!t) return false;
    return !TRANSPARENT_TYPES.has(t);
  }

  private isCompletelyOccluded(x: number, y: number, z: number): boolean {
    return (
      this.isOpaqueAt(x + 1, y, z) &&
      this.isOpaqueAt(x - 1, y, z) &&
      this.isOpaqueAt(x, y + 1, z) &&
      this.isOpaqueAt(x, y - 1, z) &&
      this.isOpaqueAt(x, y, z + 1) &&
      this.isOpaqueAt(x, y, z - 1)
    );
  }

  private rebuildMeshes(): void {
    for (const mesh of this.meshes.values()) {
      this.group.remove(mesh);
      mesh.dispose();
    }
    this.meshes.clear();
    this.instanceKeys.clear();

    const buckets = {} as Record<BlockType, string[]>;
    for (const type of BLOCK_TYPES) {
      buckets[type] = [];
    }

    for (const [key, type] of this.voxels.entries()) {
      const { x, y, z } = parseVoxelKey(key);
      if (this.isCompletelyOccluded(x, y, z)) continue;
      buckets[type].push(key);
    }

    const dummy = new THREE.Object3D();

    for (const type of BLOCK_TYPES) {
      const keys = buckets[type];
      this.instanceKeys.set(type, keys);
      if (keys.length === 0) continue;

      const mat = this.materials.get(type)!;
      const mesh = new THREE.InstancedMesh(this.geometry, mat, keys.length);
      mesh.userData.blockType = type;

      for (let i = 0; i < keys.length; i++) {
        const { x, y, z } = parseVoxelKey(keys[i]);
        dummy.position.set(x, y, z);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
      }

      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
      this.meshes.set(type, mesh);
      this.group.add(mesh);
    }
  }

  public getVoxelCount(): number {
    return this.voxels.size;
  }

  public hasVoxel(x: number, y: number, z: number): boolean {
    return this.voxels.has(voxelKey(x, y, z));
  }

  public getVoxelType(x: number, y: number, z: number): BlockType | undefined {
    return this.voxels.get(voxelKey(x, y, z));
  }

  public getHeightAt(worldX: number, worldZ: number): number {
    const gx = Math.round(worldX);
    const gz = Math.round(worldZ);
    for (let y = 26; y >= 0; y--) {
      if (this.voxels.has(voxelKey(gx, y, gz))) {
        return y + 0.5;
      }
    }
    return 0.5;
  }

  public removeVoxels(keys: Iterable<string>): Array<{ coord: VoxelCoord; type: BlockType }> {
    const removed: Array<{ coord: VoxelCoord; type: BlockType }> = [];
    for (const key of keys) {
      const type = this.voxels.get(key);
      if (!type) continue;
      const coord = parseVoxelKey(key);
      if (coord.y <= 0) continue;
      this.voxels.delete(key);
      removed.push({ coord, type });
    }
    if (removed.length > 0) {
      this.rebuildMeshes();
    }
    return removed;
  }

  public raycast(raycaster: THREE.Raycaster, maxDistance = 32): VoxelHit | null {
    const meshList = Array.from(this.meshes.values());
    if (meshList.length === 0) return null;

    raycaster.far = maxDistance;
    const hits = raycaster.intersectObjects(meshList, false);
    if (hits.length === 0) return null;

    const first = hits[0];
    if (first.instanceId === undefined) return null;

    const type = first.object.userData.blockType as BlockType | undefined;
    if (!type) return null;

    const keys = this.instanceKeys.get(type);
    const key = keys?.[first.instanceId];
    if (!key) return null;

    const normal = first.face
      ? first.face.normal.clone().transformDirection(first.object.matrixWorld).normalize()
      : new THREE.Vector3(0, 1, 0);

    return {
      key,
      coord: parseVoxelKey(key),
      type,
      point: first.point.clone(),
      normal,
    };
  }

  public reset(): void {
    if (this.activeOsmMap) {
      this.loadVoxelMap(this.activeOsmMap);
    } else {
      this.generateProcedural();
    }
  }

  public dispose(): void {
    for (const mesh of this.meshes.values()) {
      this.group.remove(mesh);
      mesh.dispose();
    }
    this.meshes.clear();
    this.geometry.dispose();
    for (const mat of this.materials.values()) {
      mat.dispose();
    }
    for (const tex of this.textures) {
      tex.dispose();
    }
  }
}
