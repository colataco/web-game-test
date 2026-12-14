import { useCallback, useRef, useState } from 'react';
import { GameCanvas } from './components/GameCanvas';
import { HUD } from './components/HUD';
import type { GameWorld } from './engine/GameWorld';
import { VoxelScene } from './voxel/VoxelScene';

type SceneId = 'physics' | 'voxel';

function readInitialScene(): SceneId {
  const params = new URLSearchParams(window.location.search);
  return params.get('scene') === 'voxel' ? 'voxel' : 'physics';
}

export function App() {
  const [scene, setScene] = useState<SceneId>(readInitialScene);
  const worldRef = useRef<GameWorld | null>(null);

  const handleSwitchScene = useCallback((next: SceneId) => {
    setScene(next);
    const url = new URL(window.location.href);
    if (next === 'voxel') {
      url.searchParams.set('scene', 'voxel');
    } else {
      url.searchParams.delete('scene');
    }
    window.history.replaceState({}, '', url.toString());
  }, []);

  const handleUndo = useCallback(() => {
    worldRef.current?.undoLastBlock();
  }, []);

  const handleClear = useCallback(() => {
    worldRef.current?.clearAll();
  }, []);

  const handlePan = useCallback((deltaX: number) => {
    worldRef.current?.panBy(deltaX);
  }, []);

  const handleToggleStickman = useCallback(() => {
    worldRef.current?.toggleStickmanMode();
  }, []);

  const handleToggleVehicle = useCallback(() => {
    worldRef.current?.toggleVehicleMode();
  }, []);

  const handleStickmanMove = useCallback((dir: -1 | 0 | 1) => {
    worldRef.current?.setStickmanMove(dir);
  }, []);

  const handleStickmanJump = useCallback(() => {
    worldRef.current?.triggerStickmanJump();
  }, []);

  return (
    <main className="relative h-full w-full overflow-hidden bg-slate-950">
      {/* Independent scene switcher */}
      <div className="pointer-events-none fixed left-1/2 top-2 z-40 -translate-x-1/2 safe-top">
        <button
          type="button"
          onClick={() => handleSwitchScene(scene === 'physics' ? 'voxel' : 'physics')}
          className="pointer-events-auto min-h-[44px] rounded-full border border-white/25 bg-slate-900/85 px-4 py-1.5 text-xs font-semibold text-white shadow-lg backdrop-blur active:scale-95"
        >
          {scene === 'physics' ? '切換：3D 體素場景' : '返回：2D 手繪物理'}
        </button>
      </div>

      {scene === 'voxel' ? (
        <VoxelScene />
      ) : (
        <>
          <GameCanvas worldRef={worldRef} />
          <HUD
            onUndo={handleUndo}
            onClear={handleClear}
            onPan={handlePan}
            onToggleStickman={handleToggleStickman}
            onToggleVehicle={handleToggleVehicle}
            onStickmanMove={handleStickmanMove}
            onStickmanJump={handleStickmanJump}
          />
        </>
      )}
    </main>
  );
}

export default App;
