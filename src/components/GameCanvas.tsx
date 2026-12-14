import { useEffect, useRef } from 'react';
import { GameWorld } from '../engine/GameWorld';

interface GameCanvasProps {
  worldRef: React.MutableRefObject<GameWorld | null>;
}

export function GameCanvas({ worldRef }: GameCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const world = new GameWorld(container);
    worldRef.current = world;
    void world.init();

    return () => {
      world.destroy();
      if (worldRef.current === world) {
        worldRef.current = null;
      }
    };
  }, [worldRef]);

  return (
    <div
      ref={containerRef}
      className="fixed inset-0 h-full w-full overflow-hidden touch-none"
    />
  );
}
