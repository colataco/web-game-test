import { MATERIAL_LIST } from '../engine/materials';
import { BIOME_META } from '../engine/TerrainManager';
import { useGameStore, type DisasterType } from '../store/useGameStore';

interface HUDProps {
  onUndo: () => void;
  onClear: () => void;
  onPan: (deltaX: number) => void;
  onToggleStickman: () => void;
  onToggleVehicle: () => void;
  onStickmanMove: (dir: -1 | 0 | 1) => void;
  onStickmanJump: () => void;
}

function InkBar() {
  const currentInk = useGameStore((s) => s.currentInk);
  const maxInk = useGameStore((s) => s.maxInk);
  const previewInkCost = useGameStore((s) => s.previewInkCost);

  const remainingAfterPreview = Math.max(0, currentInk - previewInkCost);
  const currentPct = (currentInk / maxInk) * 100;
  const afterPct = (remainingAfterPreview / maxInk) * 100;
  const insufficient = previewInkCost > currentInk;

  return (
    <div className="pointer-events-auto flex flex-col gap-1 rounded-xl bg-slate-900/80 px-3 py-2 backdrop-blur-md border border-slate-700/70 min-w-[130px] flex-1 max-w-[200px]">
      <div className="flex items-center justify-between text-xs font-medium text-slate-300">
        <span>墨水</span>
        <span className={insufficient ? 'text-red-400 font-semibold' : 'text-slate-200'}>
          {Math.round(remainingAfterPreview)} / {maxInk}
        </span>
      </div>
      <div className="relative h-2.5 w-full overflow-hidden rounded-full bg-slate-800">
        <div
          className={`absolute inset-y-0 left-0 rounded-full transition-colors ${
            insufficient ? 'bg-red-500/70' : 'bg-amber-400/60'
          }`}
          style={{ width: `${currentPct}%` }}
        />
        <div
          className="absolute inset-y-0 left-0 rounded-full bg-sky-400"
          style={{ width: `${afterPct}%` }}
        />
      </div>
    </div>
  );
}

function BiomeBadge() {
  const cameraX = useGameStore((s) => s.cameraX);
  const currentBiome = useGameStore((s) => s.currentBiome);
  const meta = BIOME_META[currentBiome];

  return (
    <div
      className={`pointer-events-none flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-semibold border backdrop-blur-md ${meta.cssBadge}`}
    >
      <span>{meta.label}</span>
      <span className="opacity-70">x:{cameraX}</span>
    </div>
  );
}

function VehicleStatusBadge() {
  const entityMode = useGameStore((s) => s.entityMode);
  const vehicleStatus = useGameStore((s) => s.vehicleStatus);

  if (entityMode !== 'vehicle') return null;

  const failed = vehicleStatus === 'failed';
  return (
    <div
      className={`pointer-events-none rounded-xl px-2.5 py-1.5 text-xs font-semibold border backdrop-blur-md ${
        failed
          ? 'bg-red-500/25 text-red-300 border-red-500/50'
          : 'bg-sky-500/25 text-sky-200 border-sky-400/50'
      }`}
    >
      {failed ? '貨物掉落！測試失敗' : '運輸車行駛中（貨物安全）'}
    </div>
  );
}

function StatsBadge() {
  const bodyCount = useGameStore((s) => s.bodyCount);
  const fps = useGameStore((s) => s.fps);

  return (
    <div className="pointer-events-none hidden md:flex items-center gap-2 rounded-xl bg-slate-900/70 px-2.5 py-1.5 text-xs text-slate-400 border border-slate-800">
      <span>積木 {bodyCount}</span>
      <span>|</span>
      <span>{fps} FPS</span>
    </div>
  );
}

function MaterialPicker() {
  const materialId = useGameStore((s) => s.materialId);
  const setMaterialId = useGameStore((s) => s.setMaterialId);

  return (
    <div className="pointer-events-auto flex items-center gap-1.5 rounded-2xl bg-slate-900/85 p-1.5 backdrop-blur-md border border-slate-700/70">
      {MATERIAL_LIST.map((mat) => {
        const active = mat.id === materialId;
        return (
          <button
            key={mat.id}
            type="button"
            onClick={() => setMaterialId(mat.id)}
            className={`min-h-11 min-w-11 flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition-all active:scale-95 ${
              active
                ? 'bg-slate-100 text-slate-950 shadow-sm'
                : 'bg-slate-800/80 text-slate-200 hover:bg-slate-700/80'
            }`}
          >
            <span
              className="inline-block h-3 w-3 rounded-full border border-black/30"
              style={{ backgroundColor: mat.cssColor }}
            />
            <span>{mat.label}</span>
          </button>
        );
      })}
    </div>
  );
}

function DisasterControls() {
  const activeDisaster = useGameStore((s) => s.activeDisaster);
  const setActiveDisaster = useGameStore((s) => s.setActiveDisaster);

  const toggle = (target: DisasterType) => {
    setActiveDisaster(activeDisaster === target ? 'none' : target);
  };

  return (
    <div className="pointer-events-auto flex items-center gap-1.5 rounded-2xl bg-slate-900/85 p-1.5 backdrop-blur-md border border-slate-700/70">
      <button
        type="button"
        onClick={() => toggle('earthquake')}
        className={`min-h-11 min-w-11 rounded-xl px-3 py-2 text-xs font-semibold transition-all active:scale-95 ${
          activeDisaster === 'earthquake'
            ? 'bg-red-500 text-white shadow-sm'
            : 'bg-slate-800/80 text-slate-200 hover:bg-slate-700/80'
        }`}
      >
        地震
      </button>
      <button
        type="button"
        onClick={() => toggle('wind')}
        className={`min-h-11 min-w-11 rounded-xl px-3 py-2 text-xs font-semibold transition-all active:scale-95 ${
          activeDisaster === 'wind'
            ? 'bg-cyan-500 text-slate-950 shadow-sm'
            : 'bg-slate-800/80 text-slate-200 hover:bg-slate-700/80'
        }`}
      >
        狂風
      </button>
    </div>
  );
}

function EntityModeControls({
  onToggleStickman,
  onToggleVehicle,
}: {
  onToggleStickman: () => void;
  onToggleVehicle: () => void;
}) {
  const entityMode = useGameStore((s) => s.entityMode);

  return (
    <div className="pointer-events-auto flex items-center gap-1.5 rounded-2xl bg-slate-900/85 p-1.5 backdrop-blur-md border border-slate-700/70">
      <button
        type="button"
        onClick={onToggleStickman}
        className={`min-h-11 min-w-11 rounded-xl px-3 py-2 text-xs font-semibold transition-all active:scale-95 ${
          entityMode === 'stickman'
            ? 'bg-amber-400 text-slate-950 shadow-sm'
            : 'bg-slate-800/80 text-slate-200 hover:bg-slate-700/80'
        }`}
      >
        火柴人
      </button>
      <button
        type="button"
        onClick={onToggleVehicle}
        className={`min-h-11 min-w-11 rounded-xl px-3 py-2 text-xs font-semibold transition-all active:scale-95 ${
          entityMode === 'vehicle'
            ? 'bg-emerald-400 text-slate-950 shadow-sm'
            : 'bg-slate-800/80 text-slate-200 hover:bg-slate-700/80'
        }`}
      >
        發車測試
      </button>
    </div>
  );
}

function StickmanTouchPad({
  onMove,
  onJump,
}: {
  onMove: (dir: -1 | 0 | 1) => void;
  onJump: () => void;
}) {
  const entityMode = useGameStore((s) => s.entityMode);
  if (entityMode !== 'stickman') return null;

  return (
    <div className="safe-x flex items-center justify-between pb-2">
      <div className="pointer-events-auto flex items-center gap-2">
        <button
          type="button"
          onPointerDown={() => onMove(-1)}
          onPointerUp={() => onMove(0)}
          onPointerLeave={() => onMove(0)}
          onPointerCancel={() => onMove(0)}
          className="min-h-12 min-w-12 rounded-2xl bg-slate-900/85 px-4 py-2 text-sm font-bold text-slate-100 border border-slate-600 active:bg-amber-400 active:text-slate-950"
        >
          左
        </button>
        <button
          type="button"
          onPointerDown={() => onMove(1)}
          onPointerUp={() => onMove(0)}
          onPointerLeave={() => onMove(0)}
          onPointerCancel={() => onMove(0)}
          className="min-h-12 min-w-12 rounded-2xl bg-slate-900/85 px-4 py-2 text-sm font-bold text-slate-100 border border-slate-600 active:bg-amber-400 active:text-slate-950"
        >
          右
        </button>
      </div>
      <button
        type="button"
        onPointerDown={onJump}
        className="pointer-events-auto min-h-12 min-w-16 rounded-2xl bg-amber-400/90 px-4 py-2 text-sm font-bold text-slate-950 border border-amber-300 active:scale-95"
      >
        跳躍
      </button>
    </div>
  );
}

export function HUD({
  onUndo,
  onClear,
  onPan,
  onToggleStickman,
  onToggleVehicle,
  onStickmanMove,
  onStickmanJump,
}: HUDProps) {
  const isReady = useGameStore((s) => s.isReady);

  return (
    <div className="pointer-events-none fixed inset-0 z-10 flex flex-col justify-between">
      {/* Top Bar */}
      <header className="safe-top safe-x flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 flex-1 flex-wrap">
          <InkBar />
          <BiomeBadge />
          <VehicleStatusBadge />
          <StatsBadge />
        </div>

        <div className="pointer-events-auto flex items-center gap-1.5">
          <button
            type="button"
            onClick={onUndo}
            className="min-h-11 min-w-11 rounded-xl bg-slate-900/80 px-3 py-2 text-xs font-semibold text-slate-200 backdrop-blur-md border border-slate-700/70 active:scale-95"
          >
            復原
          </button>
          <button
            type="button"
            onClick={onClear}
            className="min-h-11 min-w-11 rounded-xl bg-slate-900/80 px-3 py-2 text-xs font-semibold text-rose-300 backdrop-blur-md border border-slate-700/70 active:scale-95"
          >
            清空
          </button>
        </div>
      </header>

      {/* Loading indicator */}
      {!isReady && (
        <div className="flex items-center justify-center">
          <div className="rounded-xl bg-slate-900/90 px-4 py-2 text-sm text-slate-200 border border-slate-700">
            物理引擎載入中...
          </div>
        </div>
      )}

      {/* Bottom Area */}
      <div className="flex flex-col">
        <StickmanTouchPad onMove={onStickmanMove} onJump={onStickmanJump} />

        <footer className="safe-bottom safe-x flex flex-wrap items-center justify-between gap-2">
          <MaterialPicker />

          <div className="flex flex-wrap items-center gap-2">
            <EntityModeControls
              onToggleStickman={onToggleStickman}
              onToggleVehicle={onToggleVehicle}
            />
            <div className="pointer-events-auto flex items-center gap-1 rounded-2xl bg-slate-900/85 p-1.5 backdrop-blur-md border border-slate-700/70">
              <button
                type="button"
                onClick={() => onPan(-320)}
                aria-label="向左移動鏡頭"
                className="min-h-11 min-w-11 rounded-xl bg-slate-800/80 px-3 py-2 text-sm font-bold text-slate-200 active:scale-95"
              >
                &lt;
              </button>
              <button
                type="button"
                onClick={() => onPan(320)}
                aria-label="向右移動鏡頭"
                className="min-h-11 min-w-11 rounded-xl bg-slate-800/80 px-3 py-2 text-sm font-bold text-slate-200 active:scale-95"
              >
                &gt;
              </button>
            </div>
            <DisasterControls />
          </div>
        </footer>
      </div>
    </div>
  );
}
