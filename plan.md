
一、 2026 核心技術棧總覽 (Tech Stack)


架構層級	推薦框架 / 套件 (2026 最新標準)	為什麼這是目前的最佳實踐？
建置與打包	Vite 8.x + TypeScript	Vite 8 全面採用基於 Rust 的 Rolldown 統一打包器，熱更新與編譯速度極快，非常適合反覆微調物理參數。
UI 介面層	React 19 + Tailwind CSS v4	專責處理低頻互動（工具列、材質切換、墨水條、災難測試按鈕）。利用 React 19 的自動編譯最佳化減少不必要的重繪。
狀態橋接層	Zustand v5	遊戲迴圈與 React 溝通的黃金標準。支援在 React 元件外直接讀寫（useStore.getState()），讓 60 FPS 物理迴圈能無延遲更新墨水或應力數據，完全不觸發 React 整頁重新渲染。
2D 渲染引擎	PixiJS v8 (純 WebGL / WebGPU)	比原生 HTML5 Canvas 2D 快上數十倍。當開放世界出現數百個手繪積木、動態應力變色光影與碎裂粒子時，依然能穩定維持 60~120 FPS。（註：開發時建議直接用純 pixi.js 搭配 useRef 掛載，效能優於任何 React 宣告式包裝）。
2D 物理引擎	Rapier2D (@dimforge/rapier2d-compat) (首選) 或 Matter.js (快速原型)	Rapier2D 是 Rust 編譯的 WebAssembly 物理引擎，具備 SIMD 平行運算加速 與 跨平台決定性（Deterministic），且支持自由多邊形與關節斷裂，是目前網頁物理遊戲效能最強的現代標準。若想第一天最快上手，則可先用純 JS 的 Matter.js 驗證手感。
幾何與多邊形	simplify-js + poly-decomp-es	處理手繪筆畫的核心演算法庫：將高密度滑鼠座標簡化，並將 L 型、拱形等凹多邊形拆解為物理引擎可計算的凸多邊形組合。

二、 針對「第 1 & 2 階段」的架構最佳實踐 (Best Practices)

在寫程式時，請嚴格遵守以下三個現代網頁遊戲開發的鐵則，這會決定你未來能否順利擴展成開放世界與對接 Golang：

1. 徹底分離「遊戲引擎」與「React 生命週期」

• 錯誤做法：把積木的 x, y 座標存進 React 的 useState，用 requestAnimationFrame 一直呼叫 setState。這會導致網頁在畫出 20 個積木後就徹底卡死。
• 最佳實踐：建立一個純 TypeScript 類別 GameWorld.ts（完全不 import react）。在裡面管理物理引擎（Rapier/Matter）與渲染器（PixiJS）。React 元件 GameCanvas.tsx 只負責提供一個 <div ref={containerRef} /> 讓 GameWorld 掛載，並在 useEffect 卸載時呼叫 world.destroy()。

2. 使用 Zustand 的「瞬時更新 (Transient Updates)」同步 UI

• 當玩家在畫圖時，左上角的「剩餘墨水條」需要即時隨滑鼠移動而減少。
• 最佳實踐：在 GameWorld.ts 裡直接呼叫 useGameStore.getState().setPreviewInk(cost)。在 React 的 HUD.tsx 中，只讓「墨水條子元件」訂閱 previewInk 狀態。這樣滑鼠移動時，全網頁只有那條細細的墨水條在動，不會影響其他 UI。

3. 固定時間步長物理迴圈 (Fixed Timestep Loop)

• 不同玩家的螢幕更新率不同（有人 60Hz，有人 144Hz）。如果直接把物理更新綁定在螢幕幀率上，144Hz 螢幕的玩家重力會變快兩倍，導致建築提早崩塌。
• 最佳實踐：在主迴圈中使用時間累積器（Accumulator），強制物理引擎永遠以固定的 1 / 60 秒（約 16.67ms）為單位進行步進計算（world.step()），渲染層（PixiJS）則根據螢幕刷新率自由繪製。這也保證了未來與 Golang 後端 60Hz 迴圈 的物理結果 100% 一致。
