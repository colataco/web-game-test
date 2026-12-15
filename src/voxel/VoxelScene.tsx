import { useCallback, useEffect, useRef } from 'react';
import type { OsmPresetLocation } from './osm/types';
import { useVoxelStore } from './useVoxelStore';
import { VoxelHUD } from './VoxelHUD';
import { VoxelWorld } from './VoxelWorld';

export function VoxelScene() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const worldRef = useRef<VoxelWorld | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    // Guards against StrictMode double-mount and unmount before async physics init completes
    let disposed = false;

    VoxelWorld.create(container)
      .then((world) => {
        if (disposed) {
          world.destroy();
          return;
        }
        worldRef.current = world;
      })
      .catch((err: unknown) => {
        console.error('VoxelWorld 初始化失敗', err);
        const message = err instanceof Error ? err.message : '3D 場景初始化失敗';
        useVoxelStore.getState().setMapState({ mapError: message });
      });

    return () => {
      disposed = true;
      worldRef.current?.destroy();
      worldRef.current = null;
    };
  }, []);

  const handleCast = useCallback(() => {
    worldRef.current?.castCurrentAttack();
  }, []);

  const handleReset = useCallback(() => {
    worldRef.current?.resetTerrain();
  }, []);

  const handleTouchMove = useCallback((forward: number, right: number) => {
    worldRef.current?.setTouchMove(forward, right);
  }, []);

  const handleJump = useCallback(() => {
    worldRef.current?.triggerJump();
  }, []);

  const handleLoadProcedural = useCallback(() => {
    worldRef.current?.loadProceduralMap();
  }, []);

  const handleLoadPreset = useCallback((preset: OsmPresetLocation) => {
    void worldRef.current?.loadOsmPreset(preset);
  }, []);

  const handleLoadCoords = useCallback((lat: number, lon: number) => {
    void worldRef.current?.loadOsmByCoords(lat, lon);
  }, []);

  return (
    <section className="relative h-full w-full touch-none select-none overflow-hidden bg-sky-300">
      <div ref={containerRef} className="h-full w-full touch-none select-none" />
      <VoxelHUD
        onCast={handleCast}
        onReset={handleReset}
        onTouchMove={handleTouchMove}
        onJump={handleJump}
        onLoadProcedural={handleLoadProcedural}
        onLoadPreset={handleLoadPreset}
        onLoadCoords={handleLoadCoords}
      />
    </section>
  );
}
