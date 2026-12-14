import fs from 'node:fs';
import path from 'node:path';
import { test, type Page } from '@playwright/test';

const OUT_DIR = path.resolve(process.cwd(), 'test-results', 'playtest');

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
  await page.waitForTimeout(150);
}

test('自動試玩並產出手機截圖與遊戲性體檢報告', async ({ page }) => {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  await page.goto('/');
  await page.waitForFunction(() => {
    const dbg = (window as unknown as { __GAME_DEBUG__?: { getSnapshot: () => { isReady: boolean } } })
      .__GAME_DEBUG__;
    return Boolean(dbg && dbg.getSnapshot().isReady);
  });

  // 1. 初始畫面截圖
  await page.screenshot({ path: path.join(OUT_DIR, '01-initial.png') });

  // 2. 建造簡易木橋結構並截圖
  await drawStroke(page, [
    { x: 110, y: 420 },
    { x: 110, y: 660 },
  ]);
  await drawStroke(page, [
    { x: 270, y: 420 },
    { x: 270, y: 660 },
  ]);
  await drawStroke(page, [
    { x: 95, y: 440 },
    { x: 285, y: 440 },
  ]);
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(OUT_DIR, '02-bridge-weld.png') });

  const afterBuild = await page.evaluate(() =>
    (window as unknown as { __GAME_DEBUG__: { getSnapshot: () => Record<string, unknown> } })
      .__GAME_DEBUG__.getSnapshot()
  );

  // 3. 狂風測試
  await page.getByRole('button', { name: '狂風' }).click();
  await page.waitForTimeout(1800);
  await page.screenshot({ path: path.join(OUT_DIR, '03-wind-test.png') });
  const afterWind = await page.evaluate(() =>
    (window as unknown as { __GAME_DEBUG__: { getSnapshot: () => Record<string, unknown> } })
      .__GAME_DEBUG__.getSnapshot()
  );
  await page.getByRole('button', { name: '狂風' }).click();

  // 4. 地震測試
  await page.getByRole('button', { name: '地震' }).click();
  await page.waitForTimeout(1800);
  await page.screenshot({ path: path.join(OUT_DIR, '04-earthquake.png') });
  const afterQuake = await page.evaluate(() =>
    (window as unknown as { __GAME_DEBUG__: { getSnapshot: () => Record<string, unknown> } })
      .__GAME_DEBUG__.getSnapshot()
  );
  await page.getByRole('button', { name: '地震' }).click();

  // 5. 火山岩漿區測試
  await page.getByRole('button', { name: '清空' }).click();
  await page.evaluate(() => {
    (window as unknown as { __GAME_DEBUG__: { jumpToX: (x: number) => void } }).__GAME_DEBUG__.jumpToX(
      16000
    );
  });
  await page.waitForTimeout(300);
  await drawStroke(page, [
    { x: 140, y: 420 },
    { x: 240, y: 420 },
  ]);
  await page.waitForTimeout(2000);
  await page.screenshot({ path: path.join(OUT_DIR, '05-volcano-burn.png') });
  const afterVolcano = await page.evaluate(() =>
    (window as unknown as { __GAME_DEBUG__: { getSnapshot: () => Record<string, unknown> } })
      .__GAME_DEBUG__.getSnapshot()
  );

  // 6. 發車測試：自動行駛並擷取截圖（回到平原以便觀察壓橋）
  await page.evaluate(() => {
    (window as unknown as { __GAME_DEBUG__: { jumpToX: (x: number) => void } }).__GAME_DEBUG__.jumpToX(
      0
    );
  });
  await page.getByRole('button', { name: '清空' }).click();
  await page.waitForTimeout(200);
  await page.getByRole('button', { name: '發車測試' }).click();
  await page.waitForTimeout(2000);
  await page.screenshot({ path: path.join(OUT_DIR, '06-vehicle-run.png') });
  const afterVehicle = await page.evaluate(() =>
    (window as unknown as { __GAME_DEBUG__: { getSnapshot: () => Record<string, unknown> } })
      .__GAME_DEBUG__.getSnapshot()
  );

  const report = {
    generatedAt: new Date().toISOString(),
    afterBuild,
    afterWind,
    afterQuake,
    afterVolcano,
    afterVehicle,
  };
  fs.writeFileSync(
    path.join(OUT_DIR, 'metrics.json'),
    JSON.stringify(report, null, 2),
    'utf-8'
  );
});
