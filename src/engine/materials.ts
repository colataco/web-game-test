export type MaterialId = 'wood' | 'stone' | 'steel';

export interface MaterialConfig {
  id: MaterialId;
  label: string;
  density: number;
  friction: number;
  restitution: number;
  /** Contact force threshold before fracturing */
  stressThreshold: number;
  /** Joint anchor separation threshold (in px) before weld snaps */
  jointBreakStrainPx: number;
  /** Fill color in 0xRRGGBB */
  fillColor: number;
  /** Border color in 0xRRGGBB */
  strokeColor: number;
  /** CSS hex color for UI swatches */
  cssColor: string;
  /** Ink cost multiplier per unit area */
  inkMultiplier: number;
}

export const MATERIALS: Record<MaterialId, MaterialConfig> = {
  wood: {
    id: 'wood',
    label: '木頭',
    density: 0.7,
    friction: 0.65,
    restitution: 0.15,
    stressThreshold: 260,
    jointBreakStrainPx: 21,
    fillColor: 0xd99b52,
    strokeColor: 0x8c5a2b,
    cssColor: '#d99b52',
    inkMultiplier: 1.0,
  },
  stone: {
    id: 'stone',
    label: '石頭',
    density: 2.2,
    friction: 0.85,
    restitution: 0.05,
    stressThreshold: 620,
    jointBreakStrainPx: 36,
    fillColor: 0x94a3b8,
    strokeColor: 0x475569,
    cssColor: '#94a3b8',
    inkMultiplier: 1.6,
  },
  steel: {
    id: 'steel',
    label: '鋼鐵',
    density: 3.4,
    friction: 0.55,
    restitution: 0.1,
    stressThreshold: 1250,
    jointBreakStrainPx: 66,
    fillColor: 0x60a5fa,
    strokeColor: 0x1d4ed8,
    cssColor: '#60a5fa',
    inkMultiplier: 2.4,
  },
};

export const MATERIAL_LIST: MaterialConfig[] = [
  MATERIALS.wood,
  MATERIALS.stone,
  MATERIALS.steel,
];
