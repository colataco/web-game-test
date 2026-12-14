export type BlockType =
  | 'grass'
  | 'dirt'
  | 'stone'
  | 'wood'
  | 'leaves'
  | 'road'
  | 'sidewalk'
  | 'building'
  | 'glass'
  | 'roof'
  | 'water';

export interface OsmPresetLocation {
  id: string;
  name: string;
  lat: number;
  lon: number;
  radiusMeters: number;
  metersPerVoxel: number;
}

export interface VoxelMapData {
  name: string;
  center: { lat: number; lon: number };
  halfSize: number;
  metersPerVoxel: number;
  spawn: { x: number; z: number };
  voxels: Array<[number, number, number, BlockType]>;
}

export interface OverpassNode {
  type: 'node';
  id: number;
  lat: number;
  lon: number;
  tags?: Record<string, string>;
}

export interface OverpassWay {
  type: 'way';
  id: number;
  nodes: number[];
  tags?: Record<string, string>;
}

export type OverpassElement = OverpassNode | OverpassWay;

export interface OverpassResponse {
  elements: OverpassElement[];
}

export const OSM_PRESET_LOCATIONS: OsmPresetLocation[] = [
  {
    id: 'taipei-101',
    name: '台北 101 周邊',
    lat: 25.033964,
    lon: 121.564468,
    radiusMeters: 90,
    metersPerVoxel: 2.5,
  },
  {
    id: 'liberty-square',
    name: '台北自由廣場',
    lat: 25.0361,
    lon: 121.5194,
    radiusMeters: 95,
    metersPerVoxel: 2.5,
  },
  {
    id: 'shibuya',
    name: '東京澀谷十字路口',
    lat: 35.659494,
    lon: 139.700553,
    radiusMeters: 85,
    metersPerVoxel: 2.5,
  },
];
