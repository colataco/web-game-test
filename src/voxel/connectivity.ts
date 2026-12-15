import type { BlockType } from './osm/types';

export interface DetachedCell {
  key: string;
  x: number;
  y: number;
  z: number;
  type: BlockType;
}

const FACE_NEIGHBORS: ReadonlyArray<readonly [number, number, number]> = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

function keyOf(x: number, y: number, z: number): string {
  return `${x},${y},${z}`;
}

function parseKey(key: string): { x: number; y: number; z: number } {
  const [x, y, z] = key.split(',').map(Number);
  return { x, y, z };
}

/**
 * Finds voxel groups that are no longer face-connected to an anchor layer (y === anchorY).
 *
 * `isConductive` decides which block types carry connectivity. Non-conductive voxels (kerf cuts)
 * are never traversed, so a structure whose only link to the ground runs through a cut is detached.
 * Non-conductive voxels that touch a detached group and are not connected to an anchored voxel
 * are attached to that group so the cut face travels with it. Floating non-conductive
 * voxels with no anchored link are emitted as their own groups.
 */
export function findDetachedGroups(
  voxels: ReadonlyMap<string, BlockType>,
  seedKeys: Iterable<string>,
  anchorY = 0,
  isConductive: (type: BlockType) => boolean = () => true
): DetachedCell[][] {
  const anchored = new Set<string>();
  const claimed = new Set<string>();
  const groups: DetachedCell[][] = [];

  const isCond = (k: string): boolean => {
    const t = voxels.get(k);
    return t !== undefined && isConductive(t);
  };
  const isCut = (k: string): boolean => {
    const t = voxels.get(k);
    return t !== undefined && !isConductive(t);
  };

  /** Explores the conductive component containing seed. Stops early once an anchored cell is reached. */
  const exploreComponent = (seed: string): { visited: Set<string>; touchesAnchor: boolean } => {
    const visited = new Set<string>([seed]);
    const queue: string[] = [seed];
    let touchesAnchor = false;

    for (let qi = 0; qi < queue.length && !touchesAnchor; qi++) {
      const current = parseKey(queue[qi]);
      if (current.y === anchorY) {
        touchesAnchor = true;
        break;
      }
      for (const [dx, dy, dz] of FACE_NEIGHBORS) {
        const nk = keyOf(current.x + dx, current.y + dy, current.z + dz);
        if (!isCond(nk)) continue;
        if (anchored.has(nk)) {
          touchesAnchor = true;
          break;
        }
        if (!visited.has(nk)) {
          visited.add(nk);
          queue.push(nk);
        }
      }
    }
    return { visited, touchesAnchor };
  };

  const isAnchoredCell = (k: string): boolean => {
    if (anchored.has(k)) return true;
    if (claimed.has(k)) return false;
    const { visited, touchesAnchor } = exploreComponent(k);
    if (touchesAnchor) {
      for (const v of visited) anchored.add(v);
      return true;
    }
    return false;
  };

  /** Face-connected flood over unclaimed non-conductive voxels, collecting the conductive cells it touches. */
  const floodCut = (start: string): { cells: string[]; conductiveNeighbors: string[] } => {
    const cells = [start];
    const seen = new Set<string>([start]);
    const neighbors = new Set<string>();
    for (let qi = 0; qi < cells.length; qi++) {
      const cur = parseKey(cells[qi]);
      for (const [dx, dy, dz] of FACE_NEIGHBORS) {
        const nk = keyOf(cur.x + dx, cur.y + dy, cur.z + dz);
        if (!voxels.has(nk) || claimed.has(nk)) continue;
        if (isCond(nk)) {
          neighbors.add(nk);
          continue;
        }
        if (!seen.has(nk)) {
          seen.add(nk);
          cells.push(nk);
        }
      }
    }
    return { cells, conductiveNeighbors: [...neighbors] };
  };

  const toCells = (keys: Iterable<string>): DetachedCell[] => {
    const out: DetachedCell[] = [];
    for (const k of keys) {
      const { x, y, z } = parseKey(k);
      out.push({ key: k, x, y, z, type: voxels.get(k)! });
    }
    return out;
  };

  for (const seed of seedKeys) {
    if (!voxels.has(seed) || claimed.has(seed) || anchored.has(seed)) continue;

    if (isCond(seed)) {
      const { visited, touchesAnchor } = exploreComponent(seed);
      if (touchesAnchor) {
        for (const v of visited) anchored.add(v);
        continue;
      }

      for (const v of visited) claimed.add(v);
      const members: string[] = [...visited];

      // Attach kerf (non-conductive) floods touching this detached group, unless they are anchored
      for (let mi = 0; mi < members.length; mi++) {
        const cur = parseKey(members[mi]);
        for (const [dx, dy, dz] of FACE_NEIGHBORS) {
          const nk = keyOf(cur.x + dx, cur.y + dy, cur.z + dz);
          if (claimed.has(nk) || !isCut(nk)) continue;
          const flood = floodCut(nk);
          if (flood.conductiveNeighbors.some(isAnchoredCell)) continue;
          for (const c of flood.cells) {
            claimed.add(c);
            members.push(c);
          }
        }
      }

      groups.push(toCells(members));
      continue;
    }

    // Seed is non-conductive: floating kerf with no anchored link becomes its own group.
    // Kerf touching a detached conductive group is handled when that group is processed.
    const flood = floodCut(seed);
    if (flood.conductiveNeighbors.length > 0) continue;
    for (const c of flood.cells) claimed.add(c);
    groups.push(toCells(flood.cells));
  }

  return groups;
}
