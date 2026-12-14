import type {
  BlockType,
  OverpassNode,
  OverpassResponse,
  OverpassWay,
  VoxelMapData,
} from './types';

interface GridPoint {
  x: number;
  z: number;
}

function key3(x: number, y: number, z: number): string {
  return `${x},${y},${z}`;
}

function key2(x: number, z: number): string {
  return `${x},${z}`;
}

function projectToGrid(
  lat: number,
  lon: number,
  centerLat: number,
  centerLon: number,
  metersPerVoxel: number
): GridPoint {
  const cosLat = Math.max(0.2, Math.cos((centerLat * Math.PI) / 180));
  const mx = (lon - centerLon) * 111320 * cosLat;
  // North = -Z in Three.js standard right-handed coordinates
  const mz = -(lat - centerLat) * 111320;
  return {
    x: Math.round(mx / metersPerVoxel),
    z: Math.round(mz / metersPerVoxel),
  };
}

function pointInPolygon(px: number, pz: number, poly: GridPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const zi = poly[i].z;
    const xj = poly[j].x;
    const zj = poly[j].z;

    const intersect =
      zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function rasterizePolygon(
  poly: GridPoint[],
  halfSize: number,
  onCell: (x: number, z: number) => void
): void {
  if (poly.length < 3) return;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (const p of poly) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
  }

  const x0 = Math.max(-halfSize, Math.floor(minX));
  const x1 = Math.min(halfSize - 1, Math.ceil(maxX));
  const z0 = Math.max(-halfSize, Math.floor(minZ));
  const z1 = Math.min(halfSize - 1, Math.ceil(maxZ));

  for (let x = x0; x <= x1; x++) {
    for (let z = z0; z <= z1; z++) {
      if (pointInPolygon(x + 0.5, z + 0.5, poly)) {
        onCell(x, z);
      }
    }
  }
}

function rasterizePolyline(
  points: GridPoint[],
  halfWidth: number,
  halfSize: number,
  onCell: (x: number, z: number) => void
): void {
  for (let i = 0; i < points.length - 1; i++) {
    let x0 = points[i].x;
    let z0 = points[i].z;
    const x1 = points[i + 1].x;
    const z1 = points[i + 1].z;

    const dx = Math.abs(x1 - x0);
    const dz = Math.abs(z1 - z0);
    const sx = x0 < x1 ? 1 : -1;
    const sz = z0 < z1 ? 1 : -1;
    let err = dx - dz;

    let steps = 0;
    while (steps < 256) {
      steps++;
      for (let ox = -halfWidth; ox <= halfWidth; ox++) {
        for (let oz = -halfWidth; oz <= halfWidth; oz++) {
          const cx = x0 + ox;
          const cz = z0 + oz;
          if (cx >= -halfSize && cx < halfSize && cz >= -halfSize && cz < halfSize) {
            onCell(cx, cz);
          }
        }
      }
      if (x0 === x1 && z0 === z1) break;
      const e2 = 2 * err;
      if (e2 > -dz) {
        err -= dz;
        x0 += sx;
      }
      if (e2 < dx) {
        err += dx;
        z0 += sz;
      }
    }
  }
}

function parseBuildingHeightVoxels(tags: Record<string, string>, metersPerVoxel: number): number {
  const rawHeight = tags['height'];
  if (rawHeight) {
    const meters = parseFloat(rawHeight.replace(/[^\d.]/g, ''));
    if (Number.isFinite(meters) && meters > 0) {
      return Math.max(3, Math.min(20, Math.round(meters / metersPerVoxel)));
    }
  }

  const rawLevels = tags['building:levels'];
  if (rawLevels) {
    const levels = parseFloat(rawLevels);
    if (Number.isFinite(levels) && levels > 0) {
      return Math.max(3, Math.min(20, Math.round((levels * 3.4) / metersPerVoxel)));
    }
  }

  return 5;
}

function getRoadHalfWidth(highway: string): number {
  if (
    highway === 'motorway' ||
    highway === 'trunk' ||
    highway === 'primary' ||
    highway === 'secondary'
  ) {
    return 1;
  }
  return 0;
}

export function convertOsmToVoxelMap(
  osm: OverpassResponse,
  options: {
    name: string;
    centerLat: number;
    centerLon: number;
    radiusMeters: number;
    metersPerVoxel: number;
  }
): VoxelMapData {
  const { name, centerLat, centerLon, radiusMeters, metersPerVoxel } = options;
  const halfSize = Math.max(16, Math.min(32, Math.round(radiusMeters / metersPerVoxel)));

  const nodeMap = new Map<number, OverpassNode>();
  const ways: OverpassWay[] = [];
  const treeNodes: OverpassNode[] = [];

  for (const el of osm.elements) {
    if (el.type === 'node') {
      nodeMap.set(el.id, el);
      if (el.tags?.natural === 'tree') {
        treeNodes.push(el);
      }
    } else if (el.type === 'way') {
      ways.push(el);
    }
  }

  const voxels = new Map<string, BlockType>();
  const blocked2D = new Set<string>();
  const road2D = new Set<string>();

  // 1. Base bedrock (y=0) and default urban ground (y=1)
  for (let x = -halfSize; x < halfSize; x++) {
    for (let z = -halfSize; z < halfSize; z++) {
      voxels.set(key3(x, 0, z), 'stone');
      voxels.set(key3(x, 1, z), 'sidewalk');
    }
  }

  const projectWay = (way: OverpassWay): GridPoint[] => {
    const pts: GridPoint[] = [];
    for (const nodeId of way.nodes) {
      const n = nodeMap.get(nodeId);
      if (!n) continue;
      pts.push(projectToGrid(n.lat, n.lon, centerLat, centerLon, metersPerVoxel));
    }
    return pts;
  };

  // 2. Parks & grass
  for (const way of ways) {
    const tags = way.tags;
    if (!tags) continue;
    if (tags.leisure === 'park' || tags.landuse === 'grass' || tags.landuse === 'meadow') {
      const poly = projectWay(way);
      rasterizePolygon(poly, halfSize, (x, z) => {
        voxels.set(key3(x, 1, z), 'grass');
      });
    }
  }

  // 3. Water
  for (const way of ways) {
    const tags = way.tags;
    if (!tags) continue;
    if (tags.natural === 'water' || tags.waterway) {
      const pts = projectWay(way);
      if (pts.length >= 3 && way.nodes[0] === way.nodes[way.nodes.length - 1]) {
        rasterizePolygon(pts, halfSize, (x, z) => {
          voxels.set(key3(x, 1, z), 'water');
          blocked2D.add(key2(x, z));
        });
      } else {
        rasterizePolyline(pts, 1, halfSize, (x, z) => {
          voxels.set(key3(x, 1, z), 'water');
          blocked2D.add(key2(x, z));
        });
      }
    }
  }

  // 4. Roads
  for (const way of ways) {
    const highway = way.tags?.highway;
    if (!highway) continue;
    const pts = projectWay(way);
    const halfWidth = getRoadHalfWidth(highway);
    const isFootway = highway === 'footway' || highway === 'pedestrian' || highway === 'path';
    const block: BlockType = isFootway ? 'sidewalk' : 'road';
    rasterizePolyline(pts, halfWidth, halfSize, (x, z) => {
      voxels.set(key3(x, 1, z), block);
      road2D.add(key2(x, z));
    });
  }

  // 5. Buildings (hollow outer walls + window bands + roof)
  for (const way of ways) {
    const tags = way.tags;
    if (!tags || !tags.building) continue;
    const poly = projectWay(way);
    if (poly.length < 3) continue;

    const footprint = new Set<string>();
    const cells: GridPoint[] = [];
    rasterizePolygon(poly, halfSize, (x, z) => {
      const k = key2(x, z);
      if (!footprint.has(k)) {
        footprint.add(k);
        cells.push({ x, z });
      }
    });

    if (cells.length === 0) continue;
    const height = parseBuildingHeightVoxels(tags, metersPerVoxel);

    for (const cell of cells) {
      blocked2D.add(key2(cell.x, cell.z));
      const isEdge =
        !footprint.has(key2(cell.x + 1, cell.z)) ||
        !footprint.has(key2(cell.x - 1, cell.z)) ||
        !footprint.has(key2(cell.x, cell.z + 1)) ||
        !footprint.has(key2(cell.x, cell.z - 1));

      // Roof cap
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
  }

  // 6. Trees
  for (const node of treeNodes) {
    const pt = projectToGrid(node.lat, node.lon, centerLat, centerLon, metersPerVoxel);
    if (
      pt.x < -halfSize + 1 ||
      pt.x >= halfSize - 1 ||
      pt.z < -halfSize + 1 ||
      pt.z >= halfSize - 1
    ) {
      continue;
    }
    if (blocked2D.has(key2(pt.x, pt.z))) continue;

    for (let dy = 1; dy <= 3; dy++) {
      voxels.set(key3(pt.x, 1 + dy, pt.z), 'wood');
    }
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        for (let dy = 3; dy <= 4; dy++) {
          const k = key3(pt.x + dx, 1 + dy, pt.z + dz);
          if (!voxels.has(k)) {
            voxels.set(k, 'leaves');
          }
        }
      }
    }
  }

  // 7. Find a safe spawn point near center (prefer roads, then any non-blocked cell)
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
