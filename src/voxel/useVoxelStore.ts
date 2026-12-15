import { create } from 'zustand';

export type VoxelAttackType = 'slice' | 'missile' | 'grenade' | 'push';
export type VoxelInputMode = 'manual' | 'camera';
export type VoxelControlMode = 'look' | 'attack';
export type VoxelMaterialStyle = 'pixel' | 'smooth';

export interface VoxelAttackMeta {
  id: VoxelAttackType;
  label: string;
  keyHint: string;
  triggerHint: string;
  description: string;
  accentClass: string;
}

export const VOXEL_ATTACKS: VoxelAttackMeta[] = [
  {
    id: 'slice',
    label: '刀切 / 劍氣',
    keyHint: '1',
    triggerHint: '滑動',
    description: '近距沿滑動軌跡刀切，遠距朝滑動方向射出劍氣波',
    accentClass: 'bg-cyan-500 text-slate-950 border-cyan-300',
  },
  {
    id: 'missile',
    label: '直線飛彈',
    keyHint: '2',
    triggerHint: '點擊',
    description: '朝點擊方向直線高速發射飛彈，命中引爆',
    accentClass: 'bg-orange-500 text-slate-950 border-orange-300',
  },
  {
    id: 'grenade',
    label: '手榴彈',
    keyHint: '3',
    triggerHint: '點擊',
    description: '朝點擊方向拋出拋物線手榴彈，撞擊後大範圍爆破',
    accentClass: 'bg-emerald-500 text-slate-950 border-emerald-300',
  },
  {
    id: 'push',
    label: '衝擊',
    keyHint: '4',
    triggerHint: '點擊',
    description: '近距離掌風震碎並擊飛前方體素',
    accentClass: 'bg-violet-500 text-white border-violet-300',
  },
];

interface VoxelStoreState {
  isReady: boolean;
  selectedAttack: VoxelAttackType;
  inputMode: VoxelInputMode;
  controlMode: VoxelControlMode;
  materialStyle: VoxelMaterialStyle;
  voxelCount: number;
  fps: number;
  activeMapName: string;
  isLoadingMap: boolean;
  mapError: string | null;
  setIsReady: (ready: boolean) => void;
  setSelectedAttack: (attack: VoxelAttackType) => void;
  setInputMode: (mode: VoxelInputMode) => void;
  setControlMode: (mode: VoxelControlMode) => void;
  toggleControlMode: () => void;
  setMaterialStyle: (style: VoxelMaterialStyle) => void;
  toggleMaterialStyle: () => void;
  setStats: (voxelCount: number, fps: number) => void;
  setMapState: (partial: {
    activeMapName?: string;
    isLoadingMap?: boolean;
    mapError?: string | null;
  }) => void;
}

export const useVoxelStore = create<VoxelStoreState>((set) => ({
  isReady: false,
  selectedAttack: 'slice',
  inputMode: 'manual',
  controlMode: 'look',
  materialStyle: 'pixel',
  voxelCount: 0,
  fps: 60,
  activeMapName: '程序化地形',
  isLoadingMap: false,
  mapError: null,
  setIsReady: (isReady) => set({ isReady }),
  setSelectedAttack: (selectedAttack) => set({ selectedAttack }),
  setInputMode: (inputMode) => set({ inputMode }),
  setControlMode: (controlMode) => set({ controlMode }),
  toggleControlMode: () =>
    set((state) => ({ controlMode: state.controlMode === 'look' ? 'attack' : 'look' })),
  setMaterialStyle: (materialStyle) => set({ materialStyle }),
  toggleMaterialStyle: () =>
    set((state) => ({ materialStyle: state.materialStyle === 'pixel' ? 'smooth' : 'pixel' })),
  setStats: (voxelCount, fps) => set({ voxelCount, fps }),
  setMapState: (partial) => set((state) => ({ ...state, ...partial })),
}));
