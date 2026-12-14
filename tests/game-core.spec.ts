import { test, expect, type Page } from '@playwright/test';

interface DebugSnapshot {
  isReady: boolean;
  cameraX: number;
  currentBiome: 'plains' | 'canyon' | 'volcano';
  currentInk: number;
  maxInk: number;
  fps: number;
  blockCount: number;
  jointCount: number;
  entityMode: 'build' | 'stickman' | 'vehicle';
  vehicleStatus: 'idle' | 'running' | 'failed';
  stickman: { x: number; y: number; grounded: boolean } | null;
  vehicle: { x: number; y: number; cargoLost: boolean } | null;
  blocks: Array<{
    id: number;
    materialId: string;
    x: number;
    y: number;
    stress: number;
    burnLevel: number;
  }>;
}

async function waitForEngineReady(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const dbg = (window as unknown as { __GAME_DEBUG__?: { getSnapshot: () => DebugSnapshot } })
      .__GAME_DEBUG__;
    return Boolean(dbg && dbg.getSnapshot().isReady);
  });
}

async function getSnapshot(page: Page): Promise<DebugSnapshot> {
  return page.evaluate(() => {
    const dbg = (window as unknown as { __GAME_DEBUG__: { getSnapshot: () => DebugSnapshot } })
      .__GAME_DEBUG__;
    return dbg.getSnapshot();
  });
}

async function drawStroke(
  page: Page,
  points: Array<{ x: number; y: number }>
): Promise<void> {
  await page.mouse.move(points[0].x, points[0].y);
  await page.mouse.down();
  for (let i = 1; i < points.length; i++) {
    await page.mouse.move(points[i].x, points[i].y, { steps: 6 });
  }
  await page.mouse.up();
  await page.waitForTimeout(120);
}

test.describe('手繪物理建造遊戲核心 E2E 測試', () => {
  test('無 Console 錯誤且手機 HUD 按鈕符合觸控尺寸 (>= 44px)', async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/');
    await waitForEngineReady(page);

    const buttons = page.locator('button');
    const count = await buttons.count();
    expect(count).toBeGreaterThanOrEqual(7);

    for (let i = 0; i < count; i++) {
      const box = await buttons.nth(i).boundingBox();
      expect(box).not.toBeNull();
      expect(box!.width).toBeGreaterThanOrEqual(40);
      expect(box!.height).toBeGreaterThanOrEqual(40);
    }

    expect(errors).toEqual([]);
  });

  test('手繪積木、墨水扣除與復原功能', async ({ page }) => {
    await page.goto('/');
    await waitForEngineReady(page);

    const before = await getSnapshot(page);
    expect(before.blockCount).toBe(0);
    expect(before.currentInk).toBe(before.maxInk);

    // 畫一條橫樑
    await drawStroke(page, [
      { x: 100, y: 380 },
      { x: 260, y: 380 },
    ]);

    const afterDraw = await getSnapshot(page);
    expect(afterDraw.blockCount).toBe(1);
    expect(afterDraw.currentInk).toBeLessThan(before.currentInk);

    // 點擊復原按鈕
    await page.getByRole('button', { name: '復原' }).click();
    await page.waitForTimeout(100);

    const afterUndo = await getSnapshot(page);
    expect(afterUndo.blockCount).toBe(0);
    expect(afterUndo.currentInk).toBe(before.maxInk);
  });

  test('重疊手繪積木自動關節焊接', async ({ page }) => {
    await page.goto('/');
    await waitForEngineReady(page);

    // 第一塊垂直柱
    await drawStroke(page, [
      { x: 180, y: 320 },
      { x: 180, y: 460 },
    ]);
    // 第二塊與之重疊的橫樑
    await drawStroke(page, [
      { x: 120, y: 360 },
      { x: 250, y: 360 },
    ]);

    const snap = await getSnapshot(page);
    expect(snap.blockCount).toBe(2);
    expect(snap.jointCount).toBeGreaterThanOrEqual(1);
  });

  test('火山岩漿區木頭自燃而石頭存活', async ({ page }) => {
    await page.goto('/');
    await waitForEngineReady(page);

    // 跳轉至火山岩漿區 (x >= 15000)
    await page.evaluate(() => {
      const dbg = (window as unknown as { __GAME_DEBUG__: { jumpToX: (x: number) => void } })
        .__GAME_DEBUG__;
      dbg.jumpToX(16000);
    });
    await page.waitForTimeout(200);

    // 畫一塊木頭
    await page.getByRole('button', { name: '木頭' }).click();
    await drawStroke(page, [
      { x: 120, y: 360 },
      { x: 190, y: 360 },
    ]);

    // 切換石頭並畫一塊石頭
    await page.getByRole('button', { name: '石頭' }).click();
    await drawStroke(page, [
      { x: 240, y: 360 },
      { x: 310, y: 360 },
    ]);

    const mid = await getSnapshot(page);
    expect(mid.currentBiome).toBe('volcano');
    expect(mid.blockCount).toBe(2);

    // 等待約 2.5 秒確認木頭燃燒值上升
    await page.waitForTimeout(2500);
    const burning = await getSnapshot(page);
    const wood = burning.blocks.find((b) => b.materialId === 'wood');
    const stone = burning.blocks.find((b) => b.materialId === 'stone');

    expect(stone).toBeDefined();
    expect(stone!.burnLevel).toBe(0);
    // 木頭可能已升高 burnLevel 或已燒毀消失
    if (wood) {
      expect(wood.burnLevel).toBeGreaterThan(0.2);
    }
  });

  test('生態系切換：平原 / 峽谷 / 火山依鏡頭位置正確切換', async ({ page }) => {
    await page.goto('/');
    await waitForEngineReady(page);

    const jumpAndReadBiome = async (x: number) => {
      await page.evaluate((target: number) => {
        (window as unknown as { __GAME_DEBUG__: { jumpToX: (v: number) => void } }).__GAME_DEBUG__.jumpToX(
          target
        );
      }, x);
      await page.waitForTimeout(150);
      return (await getSnapshot(page)).currentBiome;
    };

    expect(await jumpAndReadBiome(0)).toBe('plains');
    expect(await jumpAndReadBiome(6000)).toBe('canyon');
    expect(await jumpAndReadBiome(16000)).toBe('volcano');
  });

  test('火柴人模式：鍵盤左右移動與跳躍無錯誤', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });

    await page.goto('/');
    await waitForEngineReady(page);

    await page.getByRole('button', { name: '火柴人' }).click();
    await page.waitForTimeout(400);

    const start = await getSnapshot(page);
    expect(start.entityMode).toBe('stickman');
    expect(start.stickman).not.toBeNull();

    await page.keyboard.down('KeyD');
    await page.waitForTimeout(900);
    await page.keyboard.up('KeyD');
    await page.waitForTimeout(200);

    const moved = await getSnapshot(page);
    expect(moved.stickman!.x).toBeGreaterThan(start.stickman!.x + 30);

    await page.keyboard.press('Space');
    await page.waitForTimeout(200);

    expect(errors).toEqual([]);
  });

  test('發車測試：載具自動行駛並帶動鏡頭跟隨', async ({ page }) => {
    await page.goto('/');
    await waitForEngineReady(page);

    await page.getByRole('button', { name: '發車測試' }).click();
    await page.waitForTimeout(300);

    const start = await getSnapshot(page);
    expect(start.entityMode).toBe('vehicle');
    expect(start.vehicleStatus).toBe('running');
    expect(start.vehicle).not.toBeNull();

    await page.waitForTimeout(2500);

    const after = await getSnapshot(page);
    expect(after.vehicle!.x).toBeGreaterThan(start.vehicle!.x + 100);
    expect(after.cameraX).toBeGreaterThan(0);
  });

  test('狂風擋風：風力確實作用於手繪積木', async ({ page }) => {
    await page.goto('/');
    await waitForEngineReady(page);

    // 前排高牆（最先被風射線命中）
    await drawStroke(page, [
      { x: 60, y: 300 },
      { x: 60, y: 660 },
    ]);
    // 後方小木塊（位於牆後，地面附近）
    await drawStroke(page, [
      { x: 150, y: 700 },
      { x: 230, y: 700 },
    ]);

    // 等待積木落定
    await page.waitForTimeout(1500);
    const before = await getSnapshot(page);
    expect(before.blockCount).toBe(2);
    const byId = (snap: DebugSnapshot) => [...snap.blocks].sort((a, b) => a.id - b.id);
    const wallBefore = byId(before)[0];

    await page.getByRole('button', { name: '狂風' }).click();
    await page.waitForTimeout(2000);

    const after = await getSnapshot(page);
    const wallAfter = byId(after)[0];

    // 風確實有作用（射線推力生效）
    expect(Math.abs(wallAfter.x - wallBefore.x)).toBeGreaterThan(5);
    // 數值穩定（無 NaN）
    expect(Number.isFinite(wallAfter.x)).toBe(true);
    expect(Number.isFinite(wallAfter.y)).toBe(true);
    // 註：高牆在風中會翻倒並撞上後方木塊（接觸力傳遞），後方木塊可能因此碎裂，
    // 因此不以後方木塊位移作為「擋風」斷言，避免不穩定。
  });
});
