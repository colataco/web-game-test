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

export interface RemovedVoxel {
  coord: VoxelCoord;
  type: BlockType;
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
  'scorched',
  'cut',
];

const TRANSPARENT_TYPES = new Set<BlockType>(['glass', 'water', 'leaves']);
const SCORCHABLE_TYPES = new Set<BlockType>([
  'building',
  'stone',
  'wood',
  'roof',
  'road',
  'sidewalk',
  'dirt',
  'grass',
]);

/** Side length (in voxels, x and z) of one render chunk. */
export const CHUNK_SIZE = 8;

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
  scorched: 0x2a2725,
  cut: 0x9c7b63,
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
  scorched: 0x111111,
  cut: 0xe8d5c0,
};

export function voxelKey(x: number, y: number, z: number): string {
  return `${x},${y},${z}`;
}

export function parseVoxelKey(key: string): VoxelCoord {
  const [x, y, z] = key.split(',').map(Number);
  return { x, y, z };
}

function chunkKeyOf(x: number, z: number): string {
  return `${Math.floor(x / CHUNK_SIZE)},${Math.floor(z / CHUNK_SIZE)}`;
}

function columnKeyOf(x: number, z: number): string {
  return `${x},${z}`;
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

function createSmoothTexture(
  baseHex: number,
  accentHex: number,
  isScorched: boolean
): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const base = new THREE.Color(baseHex);
    const accent = new THREE.Color(accentHex);

    const grad = ctx.createLinearGradient(0, 0, size, size);
    grad.addColorStop(0, `#${base.getHexString()}`);
    grad.addColorStop(1, `#${accent.getHexString()}`);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    // Subtle smooth material grain
    for (let i = 0; i < 120; i++) {
      const px = Math.floor(deterministicRandom2D(i, baseHex, 41) * size);
      const py = Math.floor(deterministicRandom2D(i, accentHex, 59) * size);
      const alpha = isScorched ? 0.16 : 0.05;
      ctx.fillStyle = i % 2 === 0 ? `rgba(255,255,255,${alpha})` : `rgba(0,0,0,${alpha})`;
      ctx.fillRect(px, py, 2, 2);
    }

    if (isScorched) {
      // Cracks & charred slash marks on damaged surface
      ctx.strokeStyle = 'rgba(8, 8, 10, 0.85)';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(6, 12);
      ctx.lineTo(28, 30);
      ctx.lineTo(56, 50);
      ctx.moveTo(28, 30);
      ctx.lineTo(44, 16);
      ctx.moveTo(22, 46);
      ctx.lineTo(36, 36);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(249, 115, 22, 0.35)';
      ctx.lineWidth = 1;
      ctx.stroke();
    } else {
      // Soft bevel border for sleek architectural look
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.lineWidth = 1;
      ctx.strokeRect(0.5, 0.5, size - 1, size - 1);
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** Cut-face texture: base block color, pale fractured interior and jagged crack lines. */
function createFractureTexture(baseHex: number, accentHex: number, smooth: boolean): THREE.CanvasTexture {
  const size = smooth ? 64 : 16;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = `#${new THREE.Color(baseHex).getHexString()}`;
    ctx.fillRect(0, 0, size, size);

    // Pale, rough interior exposed by the fracture
    ctx.fillStyle = 'rgba(245, 239, 230, 0.55)';
    ctx.fillRect(0, 0, size, Math.max(2, size * 0.12));
    ctx.fillRect(0, size - Math.max(2, size * 0.1), size, Math.max(2, size * 0.1));

    for (let i = 0; i < size * 2; i++) {
      const px = Math.floor(deterministicRandom2D(i, baseHex, 73) * size);
      const py = Math.floor(deterministicRandom2D(i, accentHex, 79) * size);
      ctx.fillStyle = i % 3 === 0 ? 'rgba(255,255,255,0.18)' : 'rgba(0,0,0,0.14)';
      ctx.fillRect(px, py, smooth ? 2 : 1, smooth ? 2 : 1);
    }

    // Jagged crack line, deterministic per block color
    ctx.strokeStyle = 'rgba(20, 16, 14, 0.7)';
    ctx.lineWidth = smooth ? 1.5 : 1;
    ctx.beginPath();
    let cx = size * (0.1 + deterministicRandom2D(3, baseHex, 83) * 0.2);
    let cy = size * 0.05;
    ctx.moveTo(cx, cy);
    const steps = smooth ? 9 : 5;
    for (let s = 1; s <= steps; s++) {
      cx += (deterministicRandom2D(s, baseHex, 89) - 0.3) * size * 0.22;
      cy = (s / steps) * size * 0.95;
      ctx.lineTo(cx, cy);
    }
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255,255,255,0.25)';
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, 0.5, size - 1, size - 1);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.magFilter = smooth ? THREE.LinearFilter : THREE.NearestFilter;
  texture.minFilter = smooth ? THREE.LinearMipmapLinearFilter : THREE.NearestFilter;
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** Flat sliced cross-section texture for Fruit-Ninja cut cap faces: bright interior + subtle grain + seared edge. */
function createCutCapTexture(baseHex: number, smooth: boolean): THREE.CanvasTexture {
  const size = smooth ? 64 : 16;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const inner = new THREE.Color(baseHex).lerp(new THREE.Color(0xf5efe6), 0.42);
    ctx.fillStyle = `#${inner.getHexString()}`;
    ctx.fillRect(0, 0, size, size);

    // Subtle sliced interior striations
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = smooth ? 1.5 : 1;
    const step = smooth ? 8 : 4;
    for (let y = step; y < size; y += step) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(size, y + (deterministicRandom2D(y, baseHex, 97) - 0.5) * 3);
      ctx.stroke();
    }

    // Fine internal speckles
    for (let i = 0; i < size; i++) {
      const px = Math.floor(deterministicRandom2D(i, baseHex, 101) * size);
      const py = Math.floor(deterministicRandom2D(i, baseHex, 103) * size);
      ctx.fillStyle = i % 2 === 0 ? 'rgba(255, 255, 255, 0.16)' : 'rgba(30, 22, 18, 0.14)';
      ctx.fillRect(px, py, smooth ? 2 : 1, smooth ? 2 : 1);
    }

    // Crisp seared blade rim
    ctx.strokeStyle = 'rgba(32, 24, 20, 0.65)';
    ctx.lineWidth = smooth ? 3 : 1;
    ctx.strokeRect(0.5, 0.5, size - 1, size - 1);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = smooth ? THREE.LinearFilter : THREE.NearestFilter;
  texture.minFilter = smooth ? THREE.LinearMipmapLinearFilter : THREE.NearestFilter;
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export class VoxelTerrain {
  public halfSize = 16;
  public readonly group = new THREE.Group();
  public readonly cubeGeometry: THREE.BoxGeometry;

  private voxels = new Map<string, BlockType>();
  /** Keys of voxels per render chunk (for chunk-local rebuilds). */
  private chunkCells = new Map<string, Set<string>>();
  private chunkMeshes = new Map<string, Map<BlockType, THREE.InstancedMesh>>();
  private dirtyChunks = new Set<string>();
  private loadedChunks = new Set<string>();
  /** Highest solid voxel y per (x, z) column. */
  private columnTops = new Map<string, number>();
  private materials = new Map<BlockType, THREE.MeshLambertMaterial>();
  private pixelTextures = new Map<BlockType, THREE.CanvasTexture>();
  private smoothTextures = new Map<BlockType, THREE.CanvasTexture>();
  private fractureMaterials = new Map<BlockType, THREE.MeshLambertMaterial>();
  private fracturePixelTextures = new Map<BlockType, THREE.CanvasTexture>();
  private fractureSmoothTextures = new Map<BlockType, THREE.CanvasTexture>();
  private cutCapMaterials = new Map<BlockType, THREE.MeshLambertMaterial>();
  private cutCapPixelTextures = new Map<BlockType, THREE.CanvasTexture>();
  private cutCapSmoothTextures = new Map<BlockType, THREE.CanvasTexture>();
  private textures: THREE.CanvasTexture[] = [];
  private activeOsmMap: VoxelMapData | null = null;

  constructor() {
    this.cubeGeometry = new THREE.BoxGeometry(1, 1, 1);

    for (const type of BLOCK_TYPES) {
      // Cut (kerf) voxels show a sliced interior instead of the outer voxel skin
      const pixelTex =
        type === 'cut'
          ? createCutCapTexture(BLOCK_COLORS[type], false)
          : createVoxelTexture(BLOCK_COLORS[type], BLOCK_ACCENTS[type]);
      const smoothTex =
        type === 'cut'
          ? createCutCapTexture(BLOCK_COLORS[type], true)
          : createSmoothTexture(BLOCK_COLORS[type], BLOCK_ACCENTS[type], type === 'scorched');
      this.pixelTextures.set(type, pixelTex);
      this.smoothTextures.set(type, smoothTex);
      this.textures.push(pixelTex, smoothTex);

      const isTransparent = type === 'glass' || type === 'water';
      const mat = new THREE.MeshLambertMaterial({
        map: pixelTex,
        transparent: isTransparent,
        opacity: type === 'glass' ? 0.72 : type === 'water' ? 0.82 : 1,
      });
      this.materials.set(type, mat);

      const fracturePixel = createFractureTexture(BLOCK_COLORS[type], BLOCK_ACCENTS[type], false);
      const fractureSmooth = createFractureTexture(BLOCK_COLORS[type], BLOCK_ACCENTS[type], true);
      this.fracturePixelTextures.set(type, fracturePixel);
      this.fractureSmoothTextures.set(type, fractureSmooth);
      this.textures.push(fracturePixel, fractureSmooth);
      this.fractureMaterials.set(
        type,
        new THREE.MeshLambertMaterial({
          map: fracturePixel,
          transparent: isTransparent,
          opacity: type === 'glass' ? 0.72 : type === 'water' ? 0.82 : 1,
        })
      );

      const cutCapPixel = createCutCapTexture(BLOCK_COLORS[type], false);
      const cutCapSmooth = createCutCapTexture(BLOCK_COLORS[type], true);
      this.cutCapPixelTextures.set(type, cutCapPixel);
      this.cutCapSmoothTextures.set(type, cutCapSmooth);
      this.textures.push(cutCapPixel, cutCapSmooth);
      this.cutCapMaterials.set(
        type,
        new THREE.MeshLambertMaterial({
          map: cutCapPixel,
          transparent: isTransparent,
          opacity: type === 'glass' ? 0.72 : type === 'water' ? 0.82 : 1,
        })
      );
    }

    this.generateProcedural();
  }

  public setMaterialStyle(style: 'pixel' | 'smooth'): void {
    const texMap = style === 'smooth' ? this.smoothTextures : this.pixelTextures;
    const fractureMap = style === 'smooth' ? this.fractureSmoothTextures : this.fracturePixelTextures;
    const cutCapMap = style === 'smooth' ? this.cutCapSmoothTextures : this.cutCapPixelTextures;
    for (const type of BLOCK_TYPES) {
      const mat = this.materials.get(type);
      const tex = texMap.get(type);
      if (mat && tex) {
        mat.map = tex;
        mat.needsUpdate = true;
      }
      const fracMat = this.fractureMaterials.get(type);
      const fracTex = fractureMap.get(type);
      if (fracMat && fracTex) {
        fracMat.map = fracTex;
        fracMat.needsUpdate = true;
      }
      const capMat = this.cutCapMaterials.get(type);
      const capTex = cutCapMap.get(type);
      if (capMat && capTex) {
        capMat.map = capTex;
        capMat.needsUpdate = true;
      }
    }
  }

  /** Turns remaining solid voxels adjacent to removed coordinates into cracked/scorched cut faces. */
  public markScorchedAround(removedCoords: Iterable<VoxelCoord>): void {
    const offsets: ReadonlyArray<readonly [number, number, number]> = [
      [1, 0, 0],
      [-1, 0, 0],
      [0, 1, 0],
      [0, -1, 0],
      [0, 0, 1],
      [0, 0, -1],
    ];
    let changed = false;
    for (const c of removedCoords) {
      for (const [dx, dy, dz] of offsets) {
        const nx = c.x + dx;
        const ny = c.y + dy;
        const nz = c.z + dz;
        if (ny <= 0) continue;
        const k = voxelKey(nx, ny, nz);
        const type = this.voxels.get(k);
        if (type && SCORCHABLE_TYPES.has(type)) {
          this.voxels.set(k, 'scorched');
          this.dirtyChunks.add(chunkKeyOf(nx, nz));
          changed = true;
        }
      }
    }
    if (changed) {
      this.flushDirty();
    }
  }

  public getMaterial(type: BlockType): THREE.MeshLambertMaterial {
    return this.materials.get(type)!;
  }

  /** Material for falling fragments: block color with a fractured interior and crack texture. */
  public getFractureMaterial(type: BlockType): THREE.MeshLambertMaterial {
    return this.fractureMaterials.get(type)!;
  }

  /** Material for flat plane-sliced cross-section caps (Fruit-Ninja style interior). */
  public getCutCapMaterial(type: BlockType): THREE.MeshLambertMaterial {
    return this.cutCapMaterials.get(type)!;
  }

  public generateProcedural(): void {
    this.activeOsmMap = null;
    this.halfSize = 16;
    this.resetStorage();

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
          this.putVoxel(x, y, z, type);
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

    this.finalizeGeneration();
  }

  public loadVoxelMap(map: VoxelMapData): void {
    this.activeOsmMap = map;
    this.halfSize = map.halfSize;
    this.resetStorage();
    for (const [x, y, z, type] of map.voxels) {
      this.putVoxel(x, y, z, type);
    }
    this.finalizeGeneration();
  }

  private placeTree(baseX: number, baseY: number, baseZ: number): void {
    const trunkHeight = 4 + Math.floor(deterministicRandom2D(baseX, baseZ, 71) * 2);
    for (let dy = 0; dy < trunkHeight; dy++) {
      this.putVoxel(baseX, baseY + dy, baseZ, 'wood');
    }

    const crownStart = baseY + trunkHeight - 2;
    for (let dy = 0; dy <= 2; dy++) {
      const radius = dy === 2 ? 1 : 2;
      for (let dx = -radius; dx <= radius; dx++) {
        for (let dz = -radius; dz <= radius; dz++) {
          if (Math.abs(dx) === 2 && Math.abs(dz) === 2) continue;
          const k = voxelKey(baseX + dx, crownStart + dy, baseZ + dz);
          if (!this.voxels.has(k)) {
            this.putVoxel(baseX + dx, crownStart + dy, baseZ + dz, 'leaves');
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
          this.putVoxel(baseX + dx, baseY + dy, baseZ + dz, 'stone');
        }
      }
    }
  }

  public hasChunk(cx: number, cz: number): boolean {
    return this.loadedChunks.has(`${cx},${cz}`);
  }

  public getLoadedChunkCoords(): Array<[number, number]> {
    const out: Array<[number, number]> = [];
    for (const key of this.loadedChunks) {
      const [cx, cz] = key.split(',').map(Number);
      out.push([cx, cz]);
    }
    return out;
  }

  /** Deterministically generates voxels for a single 8x8 procedural chunk. */
  public generateProceduralChunk(cx: number, cz: number): Array<[number, number, number, BlockType]> {
    const minX = cx * CHUNK_SIZE;
    const minZ = cz * CHUNK_SIZE;
    const maxX = minX + CHUNK_SIZE;
    const maxZ = minZ + CHUNK_SIZE;

    const cells = new Map<string, BlockType>();
    const surfaceHeights = new Map<string, number>();

    for (let x = minX; x < maxX; x++) {
      for (let z = minZ; z < maxZ; z++) {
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
          cells.set(voxelKey(x, y, z), type);
        }
      }
    }

    const addTree = (baseX: number, baseY: number, baseZ: number) => {
      const trunkHeight = 4 + Math.floor(deterministicRandom2D(baseX, baseZ, 71) * 2);
      for (let dy = 0; dy < trunkHeight; dy++) {
        cells.set(voxelKey(baseX, baseY + dy, baseZ), 'wood');
      }
      const crownStart = baseY + trunkHeight - 2;
      for (let dy = 0; dy <= 2; dy++) {
        const radius = dy === 2 ? 1 : 2;
        for (let dx = -radius; dx <= radius; dx++) {
          for (let dz = -radius; dz <= radius; dz++) {
            if (Math.abs(dx) === 2 && Math.abs(dz) === 2) continue;
            const lx = baseX + dx;
            const lz = baseZ + dz;
            if (lx < minX || lx >= maxX || lz < minZ || lz >= maxZ) continue;
            const k = voxelKey(lx, crownStart + dy, lz);
            if (!cells.has(k)) {
              cells.set(k, 'leaves');
            }
          }
        }
      }
    };

    const addRock = (baseX: number, baseY: number, baseZ: number) => {
      for (let dy = 0; dy < 3; dy++) {
        for (let dx = 0; dx <= 1; dx++) {
          for (let dz = 0; dz <= 1; dz++) {
            if (dy === 2 && (dx === 1 || dz === 1)) continue;
            const rx = baseX + dx;
            const rz = baseZ + dz;
            if (rx < minX || rx >= maxX || rz < minZ || rz >= maxZ) continue;
            cells.set(voxelKey(rx, baseY + dy, rz), 'stone');
          }
        }
      }
    };

    for (let x = minX + 1; x < maxX - 1; x++) {
      for (let z = minZ + 1; z < maxZ - 1; z++) {
        const distFromSpawn = Math.hypot(x, z - 6);
        if (distFromSpawn < 4.5) continue;

        const r = deterministicRandom2D(x, z, 313);
        const groundY = surfaceHeights.get(`${x},${z}`) ?? 3;
        const topBlock = cells.get(voxelKey(x, groundY, z));

        if (topBlock === 'grass' && r > 0.965) {
          addTree(x, groundY + 1, z);
        } else if (r < 0.012) {
          addRock(x, groundY + 1, z);
        }
      }
    }

    if (0 >= minX && 0 < maxX && 0 >= minZ && 0 < maxZ) {
      const frontGroundY = surfaceHeights.get('0,0') ?? 3;
      addTree(0, frontGroundY + 1, 0);
    }

    const out: Array<[number, number, number, BlockType]> = [];
    for (const [k, type] of cells.entries()) {
      const { x, y, z } = parseVoxelKey(k);
      out.push([x, y, z, type]);
    }
    return out;
  }

  /** Loads voxels for a single chunk, rebuilds it and adjacent chunk faces, and returns touched columns. */
  public loadChunkVoxels(
    cx: number,
    cz: number,
    cells: ReadonlyArray<readonly [number, number, number, BlockType]>
  ): Array<[number, number]> {
    const ck = `${cx},${cz}`;
    if (this.loadedChunks.has(ck)) return [];
    this.loadedChunks.add(ck);

    const touchedCols = new Set<string>();
    for (const [x, y, z, type] of cells) {
      this.putVoxel(x, y, z, type);
      const colKey = columnKeyOf(x, z);
      const current = this.columnTops.get(colKey);
      if (current === undefined || y > current) {
        this.columnTops.set(colKey, y);
      }
      touchedCols.add(colKey);
    }

    this.dirtyChunks.add(ck);
    this.dirtyChunks.add(`${cx + 1},${cz}`);
    this.dirtyChunks.add(`${cx - 1},${cz}`);
    this.dirtyChunks.add(`${cx},${cz + 1}`);
    this.dirtyChunks.add(`${cx},${cz - 1}`);
    this.flushDirty();

    const cols: Array<[number, number]> = [];
    for (const colKey of touchedCols) {
      const [x, z] = colKey.split(',').map(Number);
      cols.push([x, z]);
    }
    return cols;
  }

  /** Unloads a single chunk, frees its meshes, and returns removed column coords for physics cleanup. */
  public unloadChunk(cx: number, cz: number): Array<[number, number]> {
    const ck = `${cx},${cz}`;
    if (!this.loadedChunks.has(ck)) return [];
    this.loadedChunks.delete(ck);

    const removedCols = new Set<string>();
    const cells = this.chunkCells.get(ck);
    if (cells) {
      for (const k of cells) {
        const { x, z } = parseVoxelKey(k);
        this.voxels.delete(k);
        const colKey = columnKeyOf(x, z);
        this.columnTops.delete(colKey);
        removedCols.add(colKey);
      }
      this.chunkCells.delete(ck);
    }

    const meshes = this.chunkMeshes.get(ck);
    if (meshes) {
      for (const mesh of meshes.values()) {
        this.group.remove(mesh);
        mesh.dispose();
      }
      this.chunkMeshes.delete(ck);
    }

    this.dirtyChunks.delete(ck);
    for (const neighbor of [
      `${cx + 1},${cz}`,
      `${cx - 1},${cz}`,
      `${cx},${cz + 1}`,
      `${cx},${cz - 1}`,
    ]) {
      if (this.loadedChunks.has(neighbor)) {
        this.dirtyChunks.add(neighbor);
      }
    }
    this.flushDirty();

    const cols: Array<[number, number]> = [];
    for (const colKey of removedCols) {
      const [x, z] = colKey.split(',').map(Number);
      cols.push([x, z]);
    }
    return cols;
  }

  private resetStorage(): void {
    for (const meshes of this.chunkMeshes.values()) {
      for (const mesh of meshes.values()) {
        this.group.remove(mesh);
        mesh.dispose();
      }
    }
    this.chunkMeshes.clear();
    this.voxels.clear();
    this.chunkCells.clear();
    this.columnTops.clear();
    this.dirtyChunks.clear();
    this.loadedChunks.clear();
  }

  private putVoxel(x: number, y: number, z: number, type: BlockType): void {
    const k = voxelKey(x, y, z);
    this.voxels.set(k, type);
    const ck = chunkKeyOf(x, z);
    let cells = this.chunkCells.get(ck);
    if (!cells) {
      cells = new Set<string>();
      this.chunkCells.set(ck, cells);
    }
    cells.add(k);
  }

  private finalizeGeneration(): void {
    this.columnTops.clear();
    for (const k of this.voxels.keys()) {
      const { x, y, z } = parseVoxelKey(k);
      const col = columnKeyOf(x, z);
      const current = this.columnTops.get(col);
      if (current === undefined || y > current) {
        this.columnTops.set(col, y);
      }
    }
    for (const ck of this.chunkCells.keys()) {
      this.loadedChunks.add(ck);
      this.dirtyChunks.add(ck);
    }
    this.flushDirty();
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

  private markDirtyAround(x: number, z: number): void {
    this.dirtyChunks.add(chunkKeyOf(x, z));
    // Occlusion depends on neighbours, which may live in adjacent chunks
    this.dirtyChunks.add(chunkKeyOf(x + 1, z));
    this.dirtyChunks.add(chunkKeyOf(x - 1, z));
    this.dirtyChunks.add(chunkKeyOf(x, z + 1));
    this.dirtyChunks.add(chunkKeyOf(x, z - 1));
  }

  private flushDirty(): void {
    for (const ck of this.dirtyChunks) {
      this.rebuildChunk(ck);
    }
    this.dirtyChunks.clear();
  }

  private rebuildChunk(ck: string): void {
    const old = this.chunkMeshes.get(ck);
    if (old) {
      for (const mesh of old.values()) {
        this.group.remove(mesh);
        mesh.dispose();
      }
      this.chunkMeshes.delete(ck);
    }

    const cells = this.chunkCells.get(ck);
    if (!cells || cells.size === 0) return;

    const buckets = new Map<BlockType, string[]>();
    for (const k of cells) {
      const type = this.voxels.get(k);
      if (!type) continue;
      const { x, y, z } = parseVoxelKey(k);
      if (this.isCompletelyOccluded(x, y, z)) continue;
      let list = buckets.get(type);
      if (!list) {
        list = [];
        buckets.set(type, list);
      }
      list.push(k);
    }

    const meshes = new Map<BlockType, THREE.InstancedMesh>();
    const dummy = new THREE.Object3D();

    for (const [type, keys] of buckets) {
      const mesh = new THREE.InstancedMesh(this.cubeGeometry, this.materials.get(type)!, keys.length);
      mesh.userData.blockType = type;
      mesh.userData.keys = keys;

      for (let i = 0; i < keys.length; i++) {
        const { x, y, z } = parseVoxelKey(keys[i]);
        dummy.position.set(x, y, z);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
      }

      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
      this.group.add(mesh);
      meshes.set(type, mesh);
    }

    this.chunkMeshes.set(ck, meshes);
  }

  private recomputeColumnTop(col: string): void {
    const top = this.columnTops.get(col);
    if (top === undefined) return;
    const [x, z] = col.split(',').map(Number);
    let t = top;
    while (t >= 0 && !this.voxels.has(voxelKey(x, t, z))) {
      t--;
    }
    if (t < 0) {
      this.columnTops.delete(col);
    } else {
      this.columnTops.set(col, t);
    }
  }

  public getVoxelCount(): number {
    return this.voxels.size;
  }

  /** Read-only view used by connectivity analysis. */
  public getVoxelMap(): ReadonlyMap<string, BlockType> {
    return this.voxels;
  }

  public getColumnTop(x: number, z: number): number | null {
    const top = this.columnTops.get(columnKeyOf(x, z));
    return top === undefined ? null : top;
  }

  public getColumnCoords(): Array<[number, number]> {
    const coords: Array<[number, number]> = [];
    for (const col of this.columnTops.keys()) {
      const [x, z] = col.split(',').map(Number);
      coords.push([x, z]);
    }
    return coords;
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

  /**
   * Changes the block type of an existing solid voxel in place (keeps it solid and collidable).
   * Used for kerf cuts so the voxel stays in the world but renders as a sliced interior.
   */
  public setVoxelType(x: number, y: number, z: number, type: BlockType): boolean {
    const key = voxelKey(x, y, z);
    if (!this.voxels.has(key) || y <= 0) return false;
    this.voxels.set(key, type);
    this.dirtyChunks.add(chunkKeyOf(x, z));
    return true;
  }

  /** Flushes pending chunk rebuilds after one or more setVoxelType calls. */
  public commitVoxelChanges(): void {
    this.flushDirty();
  }

  /** Removes voxels (bedrock at y = 0 is never removed) and rebuilds only the affected chunks. */
  public removeVoxels(keys: Iterable<string>): RemovedVoxel[] {
    const removed: RemovedVoxel[] = [];
    const touchedColumns = new Set<string>();

    for (const key of keys) {
      const type = this.voxels.get(key);
      if (!type) continue;
      const coord = parseVoxelKey(key);
      if (coord.y <= 0) continue;

      this.voxels.delete(key);
      this.chunkCells.get(chunkKeyOf(coord.x, coord.z))?.delete(key);
      this.markDirtyAround(coord.x, coord.z);
      touchedColumns.add(columnKeyOf(coord.x, coord.z));
      removed.push({ coord, type });
    }

    for (const col of touchedColumns) {
      this.recomputeColumnTop(col);
    }

    this.flushDirty();
    return removed;
  }

  public raycast(raycaster: THREE.Raycaster, maxDistance = 32): VoxelHit | null {
    const meshList: THREE.InstancedMesh[] = [];
    for (const meshes of this.chunkMeshes.values()) {
      for (const mesh of meshes.values()) {
        meshList.push(mesh);
      }
    }
    if (meshList.length === 0) return null;

    raycaster.far = maxDistance;
    const hits = raycaster.intersectObjects(meshList, false);
    if (hits.length === 0) return null;

    const first = hits[0];
    if (first.instanceId === undefined) return null;

    const type = first.object.userData.blockType as BlockType | undefined;
    const keys = first.object.userData.keys as string[] | undefined;
    if (!type || !keys) return null;

    const key = keys[first.instanceId];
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
    this.resetStorage();
    this.cubeGeometry.dispose();
    for (const mat of this.materials.values()) {
      mat.dispose();
    }
    for (const mat of this.fractureMaterials.values()) {
      mat.dispose();
    }
    for (const mat of this.cutCapMaterials.values()) {
      mat.dispose();
    }
    for (const tex of this.textures) {
      tex.dispose();
    }
  }
}
