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
 * Every cell reached from a seed is either proven anchored (connected to anchor) or
 * belongs to a detached component. Anchored results are cached so each cell is visited at most once.
 */
export function findDetachedGroups(
  voxels: ReadonlyMap<string, BlockType>,
  seedKeys: Iterable<string>,
  anchorY = 0
): DetachedCell[][] {
  const anchored = new Set<string>();
  const emitted = new Set<string>();
  const groups: DetachedCell[][] = [];

  for (const seed of seedKeys) {
    if (anchored.has(seed) || emitted.has(seed) || !voxels.has(seed)) continue;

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
        if (!voxels.has(nk)) continue;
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

    if (touchesAnchor) {
      // Every visited cell is in the same component as an anchor-connected cell
      for (const k of visited) anchored.add(k);
      continue;
    }

    const group: DetachedCell[] = [];
    for (const k of visited) {
      const { x, y, z } = parseKey(k);
      group.push({ key: k, x, y, z, type: voxels.get(k)! });
      emitted.add(k);
    }
    groups.push(group);
  }

  return groups;
}
