import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const PLAYTEST_DIR = path.resolve(ROOT, 'test-results', 'playtest');
const METRICS_PATH = path.join(PLAYTEST_DIR, 'metrics.json');
const OUTPUT_PATH = path.join(PLAYTEST_DIR, 'ai-review.md');

// Ordered by informational value; 01-initial.png (empty canvas) is intentionally skipped by default.
const SCREENSHOT_FILES = [
  '02-bridge-weld.png',
  '03-wind-test.png',
  '04-earthquake.png',
  '05-volcano-burn.png',
  '01-initial.png',
];

function loadDotEnv() {
  for (const filename of ['.env', '.env.local']) {
    const filePath = path.join(ROOT, filename);
    if (!fs.existsSync(filePath)) continue;
    const lines = fs.readFileSync(filePath, 'utf-8').split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eqIdx = line.indexOf('=');
      if (eqIdx === -1) continue;
      const key = line.slice(0, eqIdx).trim();
      let val = line.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (!(key in process.env)) {
        process.env[key] = val;
      }
    }
  }
}

async function main() {
  loadDotEnv();

  const baseUrl = (process.env.LLM_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const apiKey = process.env.LLM_API_KEY || '';
  const model = process.env.LLM_MODEL || 'gpt-4o-mini';
  const useVision = (process.env.LLM_VISION ?? 'true').toLowerCase() !== 'false';
  const maxImages = Math.max(0, parseInt(process.env.LLM_MAX_IMAGES ?? '4', 10) || 4);

  if (!apiKey || apiKey === 'your_api_key_here') {
    console.error('[ai-reviewer] 尚未設定 LLM_API_KEY。請複製 .env.example 為 .env 並填入你的 OpenAI 相容 API 設定。');
    process.exit(1);
  }

  if (!fs.existsSync(METRICS_PATH)) {
    console.error(`[ai-reviewer] 找不到試玩數據：${METRICS_PATH}`);
    console.error('請先執行 npm run test:playtest 產生試玩數據與截圖。');
    process.exit(1);
  }

  const metricsRaw = fs.readFileSync(METRICS_PATH, 'utf-8');

  const systemPrompt = `你是一位資深的 2D 物理建造遊戲（如《圍攻 Besiege》、《黏黏世界 World of Goo》、《Poly Bridge》）評測員與手機遊戲體驗顧問。
請根據自動化試玩腳本（Playwright 手機 390x844 視口）產出的數據與截圖，以繁體中文撰寫一份專業且務實的遊戲評測報告，包含：
1. 物理與系統健康度（檢查積木數量、焊接關節數、風力位移、地震反應、火山木頭燃燒與 FPS）
2. 手機端 UI 與視覺可讀性（按鈕排版、安全區、墨水條、焊點與應力視覺回饋）
3. 遊戲性與平衡性評估（墨水消耗、材質差異、生態系難度曲線）
4. Top 3 優先改進建議（具體可執行的數值或機制調整）`;

  const userText = `以下是本次 Playwright 自動試玩的數據快照 (metrics.json)：\n\`\`\`json\n${metricsRaw}\n\`\`\`\n請產出結構化的 Markdown 評測報告。`;

  let userContent;
  if (useVision) {
    const parts = [{ type: 'text', text: userText }];
    const sentImages = [];
    for (const file of SCREENSHOT_FILES) {
      if (sentImages.length >= maxImages) break;
      const fullPath = path.join(PLAYTEST_DIR, file);
      if (!fs.existsSync(fullPath)) continue;
      sentImages.push(file);
      const b64 = fs.readFileSync(fullPath).toString('base64');
      parts.push({ type: 'text', text: `截圖：${file}` });
      parts.push({
        type: 'image_url',
        image_url: { url: `data:image/png;base64,${b64}` },
      });
    }
    userContent = parts;
    console.log(`[ai-reviewer] 送出截圖（上限 ${maxImages} 張）：${sentImages.join(', ') || '無'}`);
  } else {
    userContent = userText;
  }

  console.log(`[ai-reviewer] 正在呼叫 ${baseUrl}/chat/completions (model: ${model}, vision: ${useVision})...`);

  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.4,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userContent },
      ],
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    console.error(`[ai-reviewer] API 呼叫失敗 (${response.status}):\n${errText}`);
    process.exit(1);
  }

  const data = await response.json();
  const content = data?.choices?.[0]?.message?.content;
  if (!content) {
    console.error('[ai-reviewer] API 回傳格式異常，未包含 choices[0].message.content');
    process.exit(1);
  }

  fs.writeFileSync(OUTPUT_PATH, content, 'utf-8');
  console.log(`[ai-reviewer] 評測報告已產出：${OUTPUT_PATH}\n`);
  console.log(content);
}

main().catch((err) => {
  console.error('[ai-reviewer] 執行發生錯誤：', err);
  process.exit(1);
});
