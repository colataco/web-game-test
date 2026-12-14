import { create } from 'zustand';
import type { MaterialId } from '../engine/materials';
import type { BiomeId } from '../engine/TerrainManager';
import { WORLD_SEED } from '../engine/SeededNoise';

export type DisasterType = 'none' | 'earthquake' | 'wind';
export type EntityMode = 'build' | 'stickman' | 'vehicle';
export type VehicleStatus = 'idle' | 'running' | 'failed';

export const DEFAULT_MAX_INK = 1000;

interface GameState {
  isReady: boolean;
  materialId: MaterialId;
  maxInk: number;
  currentInk: number;
  previewInkCost: number;
  activeDisaster: DisasterType;
  bodyCount: number;
  fps: number;
  cameraX: number;
  currentBiome: BiomeId;
  worldSeed: number;
  entityMode: EntityMode;
  vehicleStatus: VehicleStatus;

  setIsReady: (ready: boolean) => void;
  setMaterialId: (id: MaterialId) => void;
  setPreviewInkCost: (cost: number) => void;
  consumeInk: (cost: number) => void;
  refundInk: (amount: number) => void;
  resetInk: () => void;
  setActiveDisaster: (disaster: DisasterType) => void;
  setStats: (bodyCount: number, fps: number) => void;
  setCameraState: (cameraX: number, currentBiome: BiomeId) => void;
  setEntityMode: (mode: EntityMode) => void;
  setVehicleStatus: (status: VehicleStatus) => void;
}

export const useGameStore = create<GameState>((set) => ({
  isReady: false,
  materialId: 'wood',
  maxInk: DEFAULT_MAX_INK,
  currentInk: DEFAULT_MAX_INK,
  previewInkCost: 0,
  activeDisaster: 'none',
  bodyCount: 0,
  fps: 60,
  cameraX: 0,
  currentBiome: 'plains',
  worldSeed: WORLD_SEED,
  entityMode: 'build',
  vehicleStatus: 'idle',

  setIsReady: (isReady) => set({ isReady }),
  setMaterialId: (materialId) => set({ materialId }),
  setPreviewInkCost: (previewInkCost) => set({ previewInkCost }),
  consumeInk: (cost) =>
    set((state) => ({
      currentInk: Math.max(0, state.currentInk - cost),
      previewInkCost: 0,
    })),
  refundInk: (amount) =>
    set((state) => ({
      currentInk: Math.min(state.maxInk, state.currentInk + amount),
    })),
  resetInk: () => set((state) => ({ currentInk: state.maxInk, previewInkCost: 0 })),
  setActiveDisaster: (activeDisaster) => set({ activeDisaster }),
  setStats: (bodyCount, fps) => set({ bodyCount, fps }),
  setCameraState: (cameraX, currentBiome) => set({ cameraX, currentBiome }),
  setEntityMode: (entityMode) => set({ entityMode }),
  setVehicleStatus: (vehicleStatus) => set({ vehicleStatus }),
}));
