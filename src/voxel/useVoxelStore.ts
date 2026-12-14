import { create } from 'zustand';

export type VoxelAttackType = 'slice' | 'bomb' | 'push';
export type VoxelInputMode = 'manual' | 'camera';

export interface VoxelAttackMeta {
  id: VoxelAttackType;
  label: string;
  keyHint: string;
  description: string;
  accentClass: string;
}

export const VOXEL_ATTACKS: VoxelAttackMeta[] = [
  {
    id: 'slice',
    label: '切斷',
    keyHint: '1',
    description: '手刀斬擊，俐落切開前方方塊與建築',
    accentClass: 'bg-cyan-500 text-slate-950 border-cyan-300',
  },
  {
    id: 'bomb',
    label: '轟炸',
    keyHint: '2',
    description: '發射能量爆彈，炸出球形坑洞',
    accentClass: 'bg-orange-500 text-slate-950 border-orange-300',
  },
  {
    id: 'push',
    label: '衝擊',
    keyHint: '3',
    description: '近距離掌風震碎並擊飛前方體素',
    accentClass: 'bg-violet-500 text-white border-violet-300',
  },
];

interface VoxelStoreState {
  isReady: boolean;
  selectedAttack: VoxelAttackType;
  inputMode: VoxelInputMode;
  voxelCount: number;
  fps: number;
  activeMapName: string;
  isLoadingMap: boolean;
  mapError: string | null;
  setIsReady: (ready: boolean) => void;
  setSelectedAttack: (attack: VoxelAttackType) => void;
  setInputMode: (mode: VoxelInputMode) => void;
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
  voxelCount: 0,
  fps: 60,
  activeMapName: '程序化地形',
  isLoadingMap: false,
  mapError: null,
  setIsReady: (isReady) => set({ isReady }),
  setSelectedAttack: (selectedAttack) => set({ selectedAttack }),
  setInputMode: (inputMode) => set({ inputMode }),
  setStats: (voxelCount, fps) => set({ voxelCount, fps }),
  setMapState: (partial) => set((state) => ({ ...state, ...partial })),
}));
