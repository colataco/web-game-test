import { useCallback, useEffect, useRef } from 'react';
import type { OsmPresetLocation } from './osm/types';
import { VoxelHUD } from './VoxelHUD';
import { VoxelWorld } from './VoxelWorld';

export function VoxelScene() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const worldRef = useRef<VoxelWorld | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const world = new VoxelWorld(container);
    worldRef.current = world;

    return () => {
      world.destroy();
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
    <section className="relative h-full w-full overflow-hidden bg-sky-300">
      <div ref={containerRef} className="h-full w-full" />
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
