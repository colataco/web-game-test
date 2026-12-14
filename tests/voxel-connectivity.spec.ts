import { expect, test } from '@playwright/test';
import { findDetachedGroups } from '../src/voxel/connectivity';
import type { BlockType } from '../src/voxel/osm/types';

type Cell = [number, number, number, BlockType];

function toMap(cells: Cell[]): Map<string, BlockType> {
  return new Map(cells.map(([x, y, z, t]) => [`${x},${y},${z}`, t]));
}

const GROUND: Cell[] = [
  [-1, 0, 0, 'stone'],
  [0, 0, 0, 'stone'],
  [1, 0, 0, 'stone'],
  [2, 0, 0, 'stone'],
];

const BUILDING_FOUNDATION: Cell[] = [
  [0, 1, 0, 'building'],
  [1, 1, 0, 'building'],
];

const BUILDING_UPPER: Cell[] = [
  [0, 2, 0, 'building'],
  [0, 3, 0, 'building'],
  [1, 2, 0, 'building'],
  [1, 3, 0, 'building'],
];

const BUILDING: Cell[] = [...BUILDING_FOUNDATION, ...BUILDING_UPPER];

test.describe('voxel connectivity', () => {
  test('intact building stays anchored to the ground', () => {
    const map = toMap([...GROUND, ...BUILDING]);
    const seeds = BUILDING.map(([x, y, z]) => `${x},${y},${z}`);

    expect(findDetachedGroups(map, seeds)).toHaveLength(0);
  });

  test('removing the whole foundation detaches the upper building as one group', () => {
    const remaining = toMap([...GROUND, ...BUILDING_UPPER]);
    // Seeds are the neighbours of the removed foundation cells that still exist
    const seeds = ['0,2,0', '1,2,0', '0,0,0', '1,0,0'];

    const groups = findDetachedGroups(remaining, seeds);

    expect(groups).toHaveLength(1);
    expect(groups[0]).toHaveLength(BUILDING_UPPER.length);
    const keys = groups[0].map((c) => c.key).sort();
    expect(keys).toEqual(BUILDING_UPPER.map(([x, y, z]) => `${x},${y},${z}`).sort());
  });

  test('removing one foundation cell keeps the building anchored through its neighbour', () => {
    // Only (0,1,0) is removed; (1,1,0) still touches the ground at (1,0,0)
    const remaining = toMap([
      ...GROUND,
      [1, 1, 0, 'building'],
      ...BUILDING_UPPER,
    ]);
    const seeds = ['0,2,0', '1,0,0', '-1,0,0', '0,0,0'];

    expect(findDetachedGroups(remaining, seeds)).toHaveLength(0);
  });

  test('bedrock layer cells never produce detached groups', () => {
    const remaining = toMap([...GROUND]);
    const seeds = ['0,0,0', '1,0,0'];

    expect(findDetachedGroups(remaining, seeds)).toHaveLength(0);
  });
});
