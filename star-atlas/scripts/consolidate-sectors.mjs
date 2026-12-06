// 一次性迁移脚本：把 data/accounts/*/star-map.json 汇聚为单星系 + 最少 10 颗星的多星域结构，不打印任何密钥。
import { readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLlmConfigStore } from '../src/agents/llm.mjs';
import { createStarWriterAgent } from '../src/agents/star-writer-agent.mjs';
import { createStarMapStore } from '../src/db/star-map-store.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.resolve(process.env.STAR_ATLAS_DATA_DIR || path.join(PROJECT_ROOT, 'data'));
const SECRETS_DIR = path.resolve(process.env.STAR_ATLAS_SECRETS_DIR || path.join(PROJECT_ROOT, '.data'));
const ACCOUNTS_DIR = path.join(DATA_DIR, 'accounts');

const llmConfigStore = createLlmConfigStore(SECRETS_DIR);
await llmConfigStore.initialize();
const model = await llmConfigStore.getModel();

if (!existsSync(ACCOUNTS_DIR)) {
  console.log('No accounts directory found at', ACCOUNTS_DIR);
  process.exit(0);
}

const entries = await readdir(ACCOUNTS_DIR, { withFileTypes: true });
for (const entry of entries) {
  if (!entry.isDirectory()) continue;
  const starMapPath = path.join(ACCOUNTS_DIR, entry.name, 'star-map.json');
  if (!existsSync(starMapPath)) continue;

  const starMapStore = createStarMapStore(starMapPath);
  const beforeMap = await starMapStore.read();
  const beforeSectors = beforeMap.subMaps.length;
  const writer = createStarWriterAgent({
    planetsDb: {
      getPending: async () => [],
      markPlaced: async () => {},
    },
    starMapStore,
    getModel: async () => model,
  });

  const res = await writer.consolidateExisting();
  const afterMap = res?.starMap || (await starMapStore.read());
  const afterSectors = afterMap.subMaps.length;

  console.log(`Account ${entry.name}: subMaps ${beforeSectors} -> ${afterSectors} (changed=${Boolean(res?.changed)}, aiNamed=${Boolean(res?.aiNamed)})`);
  for (const sm of afterMap.subMaps) {
    const gCount = afterMap.galaxies.filter((g) => g.subMapId === sm.id).length;
    const pCount = afterMap.planets.filter((p) => p.subMapId === sm.id).length;
    console.log(`  - ${sm.name}: planets=${pCount}, galaxies=${gCount}${sm.mode === 'exploration' ? ' [exploration]' : ''}`);
  }
}
