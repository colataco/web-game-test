import { useEffect, useState } from 'react';
import { OSM_PRESET_LOCATIONS, type OsmPresetLocation } from './osm/types';
import { VOXEL_ATTACKS, useVoxelStore } from './useVoxelStore';

interface VoxelHUDProps {
  onCast: () => void;
  onReset: () => void;
  onTouchMove: (forward: number, right: number) => void;
  onJump: () => void;
  onLoadProcedural: () => void;
  onLoadPreset: (preset: OsmPresetLocation) => void;
  onLoadCoords: (lat: number, lon: number) => void;
}

export function VoxelHUD({
  onCast,
  onReset,
  onTouchMove,
  onJump,
  onLoadProcedural,
  onLoadPreset,
  onLoadCoords,
}: VoxelHUDProps) {
  const selectedAttack = useVoxelStore((s) => s.selectedAttack);
  const setSelectedAttack = useVoxelStore((s) => s.setSelectedAttack);
  const controlMode = useVoxelStore((s) => s.controlMode);
  const toggleControlMode = useVoxelStore((s) => s.toggleControlMode);
  const materialStyle = useVoxelStore((s) => s.materialStyle);
  const toggleMaterialStyle = useVoxelStore((s) => s.toggleMaterialStyle);
  const voxelCount = useVoxelStore((s) => s.voxelCount);
  const fps = useVoxelStore((s) => s.fps);
  const inputMode = useVoxelStore((s) => s.inputMode);
  const activeMapName = useVoxelStore((s) => s.activeMapName);
  const isLoadingMap = useVoxelStore((s) => s.isLoadingMap);
  const mapError = useVoxelStore((s) => s.mapError);

  const [mapMenuOpen, setMapMenuOpen] = useState(false);
  const [latInput, setLatInput] = useState('25.033964');
  const [lonInput, setLonInput] = useState('121.564468');
  const [swipeTrail, setSwipeTrail] = useState<Array<{ x: number; y: number }>>([]);

  useEffect(() => {
    if (controlMode !== 'attack') {
      setSwipeTrail([]);
      return;
    }

    let activeId: number | null = null;
    const onDown = (e: PointerEvent) => {
      if ((e.target as HTMLElement | null)?.closest('button, input')) return;
      activeId = e.pointerId;
      setSwipeTrail([{ x: e.clientX, y: e.clientY }]);
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerId !== activeId) return;
      setSwipeTrail((prev) => [...prev.slice(-14), { x: e.clientX, y: e.clientY }]);
    };
    const onEnd = (e: PointerEvent) => {
      if (e.pointerId !== activeId) return;
      activeId = null;
      window.setTimeout(() => setSwipeTrail([]), 160);
    };

    window.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
    };
  }, [controlMode]);

  const activeMeta = VOXEL_ATTACKS.find((a) => a.id === selectedAttack) ?? VOXEL_ATTACKS[0];

  const handleCustomSubmit = () => {
    const lat = parseFloat(latInput);
    const lon = parseFloat(lonInput);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    setMapMenuOpen(false);
    onLoadCoords(lat, lon);
  };

  return (
    <div className="pointer-events-none fixed inset-0 z-20 flex flex-col justify-between p-3 safe-top safe-bottom safe-x">
      {/* Top status bar */}
      <div className="flex items-start justify-between gap-2 pt-11 sm:pt-0">
        <div className="pointer-events-auto relative">
          <div className="rounded-xl border border-white/15 bg-slate-900/75 px-3 py-2 text-xs text-slate-100 backdrop-blur">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-cyan-300">{activeMapName}</span>
              {isLoadingMap && (
                <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-300">
                  向量圖磚載入中...
                </span>
              )}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-300">
              方塊 {voxelCount} · {fps} FPS · {inputMode === 'manual' ? '手動選招' : '手勢'}
            </div>
            {mapError && (
              <div className="mt-1 text-[11px] text-rose-300">錯誤：{mapError}</div>
            )}
          </div>

          {mapMenuOpen && (
            <div className="mt-2 w-64 rounded-xl border border-white/20 bg-slate-900/95 p-3 text-xs text-slate-100 shadow-2xl backdrop-blur">
              <div className="mb-2 font-semibold text-cyan-300">選擇地圖來源（向量圖磚）</div>
              <div className="flex flex-col gap-1.5">
                <button
                  type="button"
                  disabled={isLoadingMap}
                  onClick={() => {
                    setMapMenuOpen(false);
                    onLoadProcedural();
                  }}
                  className="min-h-[38px] rounded-lg border border-white/15 bg-slate-800 px-2.5 py-1.5 text-left hover:bg-slate-700 disabled:opacity-50"
                >
                  程序化體素地形（離線預設）
                </button>
                {OSM_PRESET_LOCATIONS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={isLoadingMap}
                    onClick={() => {
                      setMapMenuOpen(false);
                      onLoadPreset(preset);
                    }}
                    className="min-h-[38px] rounded-lg border border-white/15 bg-slate-800 px-2.5 py-1.5 text-left hover:bg-slate-700 disabled:opacity-50"
                  >
                    {preset.name}
                  </button>
                ))}
              </div>

              <div className="mt-3 border-t border-white/10 pt-2">
                <div className="mb-1 text-[11px] text-slate-300">自訂經緯度（Lat / Lon）</div>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={latInput}
                    onChange={(e) => setLatInput(e.target.value)}
                    placeholder="緯度"
                    className="w-1/2 rounded-lg border border-white/15 bg-slate-950 px-2 py-1 text-[11px] text-white"
                  />
                  <input
                    type="text"
                    value={lonInput}
                    onChange={(e) => setLonInput(e.target.value)}
                    placeholder="經度"
                    className="w-1/2 rounded-lg border border-white/15 bg-slate-950 px-2 py-1 text-[11px] text-white"
                  />
                </div>
                <button
                  type="button"
                  disabled={isLoadingMap}
                  onClick={handleCustomSubmit}
                  className="mt-1.5 min-h-[36px] w-full rounded-lg bg-cyan-500 px-2.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
                >
                  從向量圖磚生成地圖
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="pointer-events-auto flex items-center gap-2">
          <button
            type="button"
            onClick={toggleControlMode}
            className={`min-h-[44px] rounded-xl border px-3 py-2 text-xs font-semibold backdrop-blur active:scale-95 ${
              controlMode === 'attack'
                ? 'border-amber-300 bg-amber-500 text-slate-950 shadow-lg'
                : 'border-white/25 bg-slate-900/85 text-slate-100'
            }`}
          >
            {controlMode === 'attack' ? '攻擊模式 (Q)' : '視角模式 (Q)'}
          </button>
          <button
            type="button"
            onClick={toggleMaterialStyle}
            className={`min-h-[44px] rounded-xl border px-3 py-2 text-xs font-semibold backdrop-blur active:scale-95 ${
              materialStyle === 'smooth'
                ? 'border-emerald-300/60 bg-emerald-500/25 text-emerald-200'
                : 'border-white/25 bg-slate-900/85 text-slate-100'
            }`}
          >
            {materialStyle === 'smooth' ? '平滑材質' : '像素材質'}
          </button>
          <button
            type="button"
            onClick={() => setMapMenuOpen((v) => !v)}
            className="min-h-[44px] rounded-xl border border-cyan-400/40 bg-slate-900/85 px-3 py-2 text-xs font-semibold text-cyan-200 backdrop-blur active:scale-95"
          >
            {mapMenuOpen ? '關閉地圖' : 'OSM 地圖'}
          </button>
          <button
            type="button"
            onClick={onReset}
            className="min-h-[44px] rounded-xl border border-white/20 bg-slate-900/80 px-3 py-2 text-xs font-medium text-white backdrop-blur active:scale-95"
          >
            重置
          </button>
        </div>
      </div>

      {/* Swipe slash trail overlay in attack mode */}
      {swipeTrail.length >= 2 && (
        <svg className="pointer-events-none fixed inset-0 h-full w-full">
          <polyline
            fill="none"
            stroke="#38bdf8"
            strokeWidth="4"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeOpacity="0.85"
            points={swipeTrail.map((p) => `${p.x},${p.y}`).join(' ')}
          />
        </svg>
      )}

      {/* Center crosshair */}
      <div className="pointer-events-none fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2">
        <div className="relative h-5 w-5">
          <div className="absolute left-1/2 top-0 h-5 w-0.5 -translate-x-1/2 bg-white/85 shadow" />
          <div className="absolute left-0 top-1/2 h-0.5 w-5 -translate-y-1/2 bg-white/85 shadow" />
        </div>
      </div>

      {/* Bottom controls */}
      <div className="flex flex-col gap-2">
        <div className="flex items-end justify-between gap-2">
          <div className="pointer-events-auto grid grid-cols-3 gap-1">
            <div />
            <button
              type="button"
              onPointerDown={() => onTouchMove(1, 0)}
              onPointerUp={() => onTouchMove(0, 0)}
              onPointerLeave={() => onTouchMove(0, 0)}
              onPointerCancel={() => onTouchMove(0, 0)}
              className="flex h-11 w-11 items-center justify-center rounded-lg border border-white/20 bg-slate-900/75 text-xs font-bold text-white backdrop-blur active:bg-slate-700"
            >
              前
            </button>
            <div />
            <button
              type="button"
              onPointerDown={() => onTouchMove(0, -1)}
              onPointerUp={() => onTouchMove(0, 0)}
              onPointerLeave={() => onTouchMove(0, 0)}
              onPointerCancel={() => onTouchMove(0, 0)}
              className="flex h-11 w-11 items-center justify-center rounded-lg border border-white/20 bg-slate-900/75 text-xs font-bold text-white backdrop-blur active:bg-slate-700"
            >
              左
            </button>
            <button
              type="button"
              onPointerDown={() => onTouchMove(-1, 0)}
              onPointerUp={() => onTouchMove(0, 0)}
              onPointerLeave={() => onTouchMove(0, 0)}
              onPointerCancel={() => onTouchMove(0, 0)}
              className="flex h-11 w-11 items-center justify-center rounded-lg border border-white/20 bg-slate-900/75 text-xs font-bold text-white backdrop-blur active:bg-slate-700"
            >
              後
            </button>
            <button
              type="button"
              onPointerDown={() => onTouchMove(0, 1)}
              onPointerUp={() => onTouchMove(0, 0)}
              onPointerLeave={() => onTouchMove(0, 0)}
              onPointerCancel={() => onTouchMove(0, 0)}
              className="flex h-11 w-11 items-center justify-center rounded-lg border border-white/20 bg-slate-900/75 text-xs font-bold text-white backdrop-blur active:bg-slate-700"
            >
              右
            </button>
          </div>

          <div className="pointer-events-auto flex items-center gap-2">
            <button
              type="button"
              onClick={onJump}
              className="min-h-[44px] rounded-xl border border-white/20 bg-slate-900/80 px-4 py-2 text-xs font-semibold text-white backdrop-blur active:scale-95"
            >
              跳躍
            </button>
            <button
              type="button"
              onClick={onCast}
              className={`min-h-[48px] rounded-xl border px-5 py-2.5 text-sm font-bold shadow-lg active:scale-95 ${activeMeta.accentClass}`}
            >
              施放「{activeMeta.label}」
            </button>
          </div>
        </div>

        <div className="pointer-events-auto mx-auto flex w-full max-w-lg flex-col items-center gap-1 rounded-2xl border border-white/15 bg-slate-900/80 p-2 backdrop-blur">
          <div className="grid w-full grid-cols-2 gap-2 sm:grid-cols-4">
            {VOXEL_ATTACKS.map((attack) => {
              const isSelected = attack.id === selectedAttack;
              return (
                <button
                  key={attack.id}
                  type="button"
                  onClick={() => setSelectedAttack(attack.id)}
                  className={`min-h-[44px] rounded-xl border px-2.5 py-1.5 text-xs font-semibold transition active:scale-95 ${
                    isSelected
                      ? attack.accentClass
                      : 'border-white/15 bg-slate-800/80 text-slate-200 hover:bg-slate-700/80'
                  }`}
                >
                  <div>
                    [{attack.keyHint}] {attack.label}
                  </div>
                  <div className="text-[10px] opacity-80">{attack.triggerHint}</div>
                </button>
              );
            })}
          </div>
          <div className="text-[11px] text-slate-300">
            {controlMode === 'attack'
              ? '攻擊模式：點擊畫面發射飛彈/手榴彈 · 滑動近距刀切或遠距劍氣（按 Q 切回視角）'
              : `${activeMeta.description}（拖曳旋轉視角 · 按 Q 切換攻擊模式）`}
          </div>
        </div>
      </div>
    </div>
  );
}
