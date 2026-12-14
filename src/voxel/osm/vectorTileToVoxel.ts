import type { VectorTileFeature, VectorTileLayer } from '@mapbox/vector-tile';
import type { BlockType, VoxelMapData } from './types';
import type { LoadedTile } from './vectorTileClient';

interface TilePoint {
  x: number;
  y: number;
}

/** Fractional voxel coordinate on the grid. A cell with index i covers [i, i + 1). */
interface GridPoint {
  x: number;
  z: number;
}

export interface GridBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface VectorTileConvertOptions {
  name: string;
  centerLat: number;
  centerLon: number;
  radiusMeters: number;
  metersPerVoxel: number;
}

export interface VectorTileChunkOptions {
  cx: number;
  cz: number;
  chunkSize: number;
  originLat: number;
  originLon: number;
  metersPerVoxel: number;
}

const DEFAULT_BUILDING_METERS = 12;
const MIN_BUILDING_VOXELS = 3;
const MAX_BUILDING_VOXELS = 20;
const TREE_CHANCE = 0.07;

const GRASS_LANDCOVER = new Set(['grass', 'farmland', 'meadow', 'scrub', 'heath', 'wood']);
const GRASS_LANDUSE = new Set([
  'park',
  'grass',
  'meadow',
  'cemetery',
  'recreation_ground',
  'pitch',
  'garden',
  'village_green',
  'allotments',
]);
const WIDE_WATERWAY = new Set(['river', 'canal']);
const WIDE_ROAD = new Set(['motorway', 'trunk', 'primary', 'secondary']);
const MINOR_ROAD = new Set(['tertiary', 'minor', 'service']);
const SIDEWALK_PATH = new Set(['path', 'pedestrian', 'track']);

function key3(x: number, y: number, z: number): string {
  return `${x},${y},${z}`;
}

function key2(x: number, z: number): string {
  return `${x},${z}`;
}

function toNumber(value: string | number | boolean | undefined): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return parseFloat(value);
  return NaN;
}

/** Inverse Web Mercator: tile-local pixel coordinates to latitude and longitude. */
function tilePointToLatLon(
  tile: { z: number; x: number; y: number },
  p: TilePoint,
  extent: number
): { lat: number; lon: number } {
  const scale = 2 ** tile.z;
  const lon = ((tile.x + p.x / extent) / scale) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * (tile.y + p.y / extent)) / scale;
  const lat = (Math.atan(Math.sinh(n)) * 180) / Math.PI;
  return { lat, lon };
}

/** Deterministic hash in [0, 1) for a grid cell, used for sparse tree placement. */
function cellHash(x: number, z: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(z, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function pointInRings(px: number, pz: number, rings: GridPoint[][]): boolean {
  // Even-odd rule across all rings: outer rings toggle inside, holes toggle back out
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i].x;
      const zi = ring[i].z;
      const xj = ring[j].x;
      const zj = ring[j].z;
      const crosses = zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi) + xi;
      if (crosses) inside = !inside;
    }
  }
  return inside;
}

function fillRings(
  rings: GridPoint[][],
  bounds: GridBounds,
  onCell: (x: number, z: number) => void
): void {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const ring of rings) {
    for (const p of ring) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.z < minZ) minZ = p.z;
      if (p.z > maxZ) maxZ = p.z;
    }
  }
  if (!Number.isFinite(minX)) return;

  const x0 = Math.max(bounds.minX, Math.floor(minX));
  const x1 = Math.min(bounds.maxX - 1, Math.floor(maxX));
  const z0 = Math.max(bounds.minZ, Math.floor(minZ));
  const z1 = Math.min(bounds.maxZ - 1, Math.floor(maxZ));

  for (let x = x0; x <= x1; x++) {
    for (let z = z0; z <= z1; z++) {
      if (pointInRings(x + 0.5, z + 0.5, rings)) {
        onCell(x, z);
      }
    }
  }
}

/** Integer Bresenham line stamping a square brush of half-width `halfWidth`. */
function strokeLine(
  points: GridPoint[],
  halfWidth: number,
  bounds: GridBounds,
  onCell: (x: number, z: number) => void
): void {
  const stamp = (cx: number, cz: number) => {
    for (let ox = -halfWidth; ox <= halfWidth; ox++) {
      for (let oz = -halfWidth; oz <= halfWidth; oz++) {
        const x = cx + ox;
        const z = cz + oz;
        if (x >= bounds.minX && x < bounds.maxX && z >= bounds.minZ && z < bounds.maxZ) {
          onCell(x, z);
        }
      }
    }
  };

  for (let i = 0; i < points.length - 1; i++) {
    let x0 = Math.floor(points[i].x);
    let z0 = Math.floor(points[i].z);
    const x1 = Math.floor(points[i + 1].x);
    const z1 = Math.floor(points[i + 1].z);

    const dx = Math.abs(x1 - x0);
    const sx = x0 < x1 ? 1 : -1;
    const dz = -Math.abs(z1 - z0);
    const sz = z0 < z1 ? 1 : -1;
    let err = dx + dz;

    for (;;) {
      stamp(x0, z0);
      if (x0 === x1 && z0 === z1) break;
      const e2 = 2 * err;
      if (e2 >= dz) {
        err += dz;
        x0 += sx;
      }
      if (e2 <= dx) {
        err += dx;
        z0 += sz;
      }
    }
  }
}

function buildingHeightVoxels(props: Record<string, string | number | boolean>, metersPerVoxel: number): number {
  let meters = toNumber(props['render_height']);
  if (!Number.isFinite(meters) || meters <= 0) {
    meters = DEFAULT_BUILDING_METERS;
  }
  const voxels = Math.round(meters / metersPerVoxel);
  return Math.max(MIN_BUILDING_VOXELS, Math.min(MAX_BUILDING_VOXELS, voxels));
}

/** Projects a feature's rings or lines from tile pixels into fractional grid coordinates. */
function projectGeometry(
  loaded: LoadedTile,
  extent: number,
  geometry: TilePoint[][],
  projector: (lat: number, lon: number) => { x: number; z: number }
): GridPoint[][] {
  return geometry.map((ring) =>
    ring.map((p) => {
      const { lat, lon } = tilePointToLatLon(loaded, p, extent);
      return projector(lat, lon);
    })
  );
}

function forEachFeature(
  tiles: LoadedTile[],
  layerName: string,
  visit: (feature: VectorTileFeature, loaded: LoadedTile, layer: VectorTileLayer) => void
): void {
  for (const loaded of tiles) {
    const layer = loaded.tile.layers[layerName];
    if (!layer) continue;
    for (let i = 0; i < layer.length; i++) {
      visit(layer.feature(i), loaded, layer);
    }
  }
}

function rasterizeVectorTilesBounds(
  tiles: LoadedTile[],
  options: {
    originLat: number;
    originLon: number;
    metersPerVoxel: number;
    bounds: GridBounds;
  }
): {
  voxels: Map<string, BlockType>;
  blocked2D: Set<string>;
  road2D: Set<string>;
} {
  const { originLat, originLon, metersPerVoxel, bounds } = options;
  const cosLat = Math.max(0.2, Math.cos((originLat * Math.PI) / 180));

  const projector = (lat: number, lon: number) => ({
    // North = -Z in Three.js standard right-handed coordinates
    x: ((lon - originLon) * 111320 * cosLat) / metersPerVoxel,
    z: (-(lat - originLat) * 111320) / metersPerVoxel,
  });

  const voxels = new Map<string, BlockType>();
  const blocked2D = new Set<string>();
  const road2D = new Set<string>();
  const wood2D = new Set<string>();

  // 1. Base bedrock (y=0) and default urban ground (y=1)
  for (let x = bounds.minX; x < bounds.maxX; x++) {
    for (let z = bounds.minZ; z < bounds.maxZ; z++) {
      voxels.set(key3(x, 0, z), 'stone');
      voxels.set(key3(x, 1, z), 'sidewalk');
    }
  }

  const paintGround = (x: number, z: number, block: BlockType) => {
    voxels.set(key3(x, 1, z), block);
  };

  // 2. Landcover (grass, farmland, woods)
  forEachFeature(tiles, 'landcover', (feature, loaded, layer) => {
    if (feature.type !== 3) return;
    const cls = String(feature.properties['class'] ?? '');
    if (!GRASS_LANDCOVER.has(cls)) return;
    const rings = projectGeometry(loaded, layer.extent, feature.loadGeometry(), projector);
    fillRings(rings, bounds, (x, z) => {
      paintGround(x, z, 'grass');
      if (cls === 'wood') wood2D.add(key2(x, z));
    });
  });

  // 3. Landuse & parks
  forEachFeature(tiles, 'landuse', (feature, loaded, layer) => {
    if (feature.type !== 3) return;
    const cls = String(feature.properties['class'] ?? '');
    if (!GRASS_LANDUSE.has(cls)) return;
    const rings = projectGeometry(loaded, layer.extent, feature.loadGeometry(), projector);
    fillRings(rings, bounds, (x, z) => paintGround(x, z, 'grass'));
  });

  forEachFeature(tiles, 'park', (feature, loaded, layer) => {
    if (feature.type !== 3) return;
    const rings = projectGeometry(loaded, layer.extent, feature.loadGeometry(), projector);
    fillRings(rings, bounds, (x, z) => paintGround(x, z, 'grass'));
  });

  // 4. Water polygons and waterway lines
  forEachFeature(tiles, 'water', (feature, loaded, layer) => {
    if (feature.type !== 3) return;
    const rings = projectGeometry(loaded, layer.extent, feature.loadGeometry(), projector);
    fillRings(rings, bounds, (x, z) => {
      voxels.set(key3(x, 1, z), 'water');
      blocked2D.add(key2(x, z));
    });
  });

  forEachFeature(tiles, 'waterway', (feature, loaded, layer) => {
    if (feature.type !== 2) return;
    const cls = String(feature.properties['class'] ?? '');
    const halfWidth = WIDE_WATERWAY.has(cls) ? 1 : 0;
    const lines = projectGeometry(loaded, layer.extent, feature.loadGeometry(), projector);
    for (const line of lines) {
      strokeLine(line, halfWidth, bounds, (x, z) => {
        voxels.set(key3(x, 1, z), 'water');
        blocked2D.add(key2(x, z));
      });
    }
  });

  // 5. Transportation (roads and paths, tunnels skipped)
  forEachFeature(tiles, 'transportation', (feature, loaded, layer) => {
    if (feature.type !== 2) return;
    const cls = String(feature.properties['class'] ?? '');
    if (feature.properties['brunnel'] === 'tunnel') return;

    let halfWidth: number;
    let block: BlockType;
    if (WIDE_ROAD.has(cls)) {
      halfWidth = 1;
      block = 'road';
    } else if (MINOR_ROAD.has(cls)) {
      halfWidth = 0;
      block = 'road';
    } else if (SIDEWALK_PATH.has(cls)) {
      halfWidth = 0;
      block = 'sidewalk';
    } else {
      return; // rail, transit, ferry, aerialway, etc. are not rendered
    }

    const lines = projectGeometry(loaded, layer.extent, feature.loadGeometry(), projector);
    for (const line of lines) {
      strokeLine(line, halfWidth, bounds, (x, z) => {
        voxels.set(key3(x, 1, z), block);
        road2D.add(key2(x, z));
      });
    }
  });

  // 6. Buildings (hollow walls with glass windows + roof cap)
  // Pad footprint query by 1 cell so wall-edge detection is seamless across chunk borders
  const paddedBounds: GridBounds = {
    minX: bounds.minX - 1,
    maxX: bounds.maxX + 1,
    minZ: bounds.minZ - 1,
    maxZ: bounds.maxZ + 1,
  };
  forEachFeature(tiles, 'building', (feature, loaded, layer) => {
    if (feature.type !== 3) return;
    const rings = projectGeometry(loaded, layer.extent, feature.loadGeometry(), projector);
    const footprint = new Set<string>();
    const cells: Array<{ x: number; z: number }> = [];
    fillRings(rings, paddedBounds, (x, z) => {
      const k = key2(x, z);
      if (!footprint.has(k)) {
        footprint.add(k);
        if (x >= bounds.minX && x < bounds.maxX && z >= bounds.minZ && z < bounds.maxZ) {
          cells.push({ x, z });
        }
      }
    });
    if (cells.length === 0) return;

    const height = buildingHeightVoxels(feature.properties, metersPerVoxel);

    for (const cell of cells) {
      blocked2D.add(key2(cell.x, cell.z));
      const isEdge =
        !footprint.has(key2(cell.x + 1, cell.z)) ||
        !footprint.has(key2(cell.x - 1, cell.z)) ||
        !footprint.has(key2(cell.x, cell.z + 1)) ||
        !footprint.has(key2(cell.x, cell.z - 1));

      voxels.set(key3(cell.x, 1 + height, cell.z), 'roof');
      if (!isEdge) continue;

      for (let dy = 1; dy < height; dy++) {
        const y = 1 + dy;
        const isWindowFloor = dy >= 2 && dy % 2 === 0;
        const isWindowCol = (cell.x + cell.z) % 2 === 0;
        const wallType: BlockType = isWindowFloor && isWindowCol ? 'glass' : 'building';
        voxels.set(key3(cell.x, y, cell.z), wallType);
      }
    }
  });

  // 7. Trees scattered deterministically inside wooded landcover
  for (const k of wood2D) {
    const [x, z] = k.split(',').map(Number);
    if (
      x < bounds.minX + 1 ||
      x >= bounds.maxX - 1 ||
      z < bounds.minZ + 1 ||
      z >= bounds.maxZ - 1
    ) {
      continue;
    }
    if (blocked2D.has(k) || road2D.has(k)) continue;
    if (cellHash(x, z) >= TREE_CHANCE) continue;

    for (let dy = 1; dy <= 3; dy++) {
      voxels.set(key3(x, 1 + dy, z), 'wood');
    }
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        for (let dy = 3; dy <= 4; dy++) {
          const leafKey = key3(x + dx, 1 + dy, z + dz);
          if (!voxels.has(leafKey)) {
            voxels.set(leafKey, 'leaves');
          }
        }
      }
    }
  }

  return { voxels, blocked2D, road2D };
}

/** Computes the geographic center and radius (in meters) covering a single chunk. */
export function chunkBoundsToLatLon(
  cx: number,
  cz: number,
  chunkSize: number,
  originLat: number,
  originLon: number,
  metersPerVoxel: number
): { lat: number; lon: number; radiusMeters: number } {
  const cosLat = Math.max(0.2, Math.cos((originLat * Math.PI) / 180));
  const centerGridX = (cx + 0.5) * chunkSize;
  const centerGridZ = (cz + 0.5) * chunkSize;
  const lat = originLat - (centerGridZ * metersPerVoxel) / 111320;
  const lon = originLon + (centerGridX * metersPerVoxel) / (111320 * cosLat);
  const radiusMeters = chunkSize * metersPerVoxel * 0.85;
  return { lat, lon, radiusMeters };
}

/** Rasterizes decoded vector tiles for a single chunk (cx, cz). */
export function rasterizeVectorTilesChunk(
  tiles: LoadedTile[],
  options: VectorTileChunkOptions
): Array<[number, number, number, BlockType]> {
  const { cx, cz, chunkSize, originLat, originLon, metersPerVoxel } = options;
  const bounds: GridBounds = {
    minX: cx * chunkSize,
    maxX: (cx + 1) * chunkSize,
    minZ: cz * chunkSize,
    maxZ: (cz + 1) * chunkSize,
  };
  const { voxels } = rasterizeVectorTilesBounds(tiles, {
    originLat,
    originLon,
    metersPerVoxel,
    bounds,
  });

  const voxelArray: Array<[number, number, number, BlockType]> = [];
  for (const [k, type] of voxels.entries()) {
    const [x, y, z] = k.split(',').map(Number);
    voxelArray.push([x, y, z, type]);
  }
  return voxelArray;
}

/**
 * Converts decoded OpenMapTiles vector tiles into the same VoxelMapData format used by the voxel world.
 * Layers: landcover/landuse/park (ground), water/waterway, transportation (roads), building (extruded walls + roof).
 */
export function convertVectorTilesToVoxelMap(
  tiles: LoadedTile[],
  options: VectorTileConvertOptions
): VoxelMapData {
  const { name, centerLat, centerLon, radiusMeters, metersPerVoxel } = options;
  const halfSize = Math.max(16, Math.min(32, Math.round(radiusMeters / metersPerVoxel)));
  const bounds: GridBounds = {
    minX: -halfSize,
    maxX: halfSize,
    minZ: -halfSize,
    maxZ: halfSize,
  };

  const { voxels, blocked2D, road2D } = rasterizeVectorTilesBounds(tiles, {
    originLat: centerLat,
    originLon: centerLon,
    metersPerVoxel,
    bounds,
  });

  // 8. Spawn near center: prefer roads, then any unblocked cell
  let spawn = { x: 0, z: 0 };
  let foundSpawn = false;

  for (let r = 0; r <= halfSize - 2 && !foundSpawn; r++) {
    for (let dx = -r; dx <= r && !foundSpawn; dx++) {
      for (let dz = -r; dz <= r && !foundSpawn; dz++) {
        if (Math.abs(dx) !== r && Math.abs(dz) !== r) continue;
        const k = key2(dx, dz);
        if (!blocked2D.has(k) && road2D.has(k)) {
          spawn = { x: dx, z: dz };
          foundSpawn = true;
        }
      }
    }
  }

  if (!foundSpawn) {
    for (let r = 0; r <= halfSize - 2 && !foundSpawn; r++) {
      for (let dx = -r; dx <= r && !foundSpawn; dx++) {
        for (let dz = -r; dz <= r && !foundSpawn; dz++) {
          const k = key2(dx, dz);
          if (!blocked2D.has(k)) {
            spawn = { x: dx, z: dz };
            foundSpawn = true;
          }
        }
      }
    }
  }

  const voxelArray: Array<[number, number, number, BlockType]> = [];
  for (const [k, type] of voxels.entries()) {
    const [x, y, z] = k.split(',').map(Number);
    voxelArray.push([x, y, z, type]);
  }

  return {
    name,
    center: { lat: centerLat, lon: centerLon },
    halfSize,
    metersPerVoxel,
    spawn,
    voxels: voxelArray,
  };
}
