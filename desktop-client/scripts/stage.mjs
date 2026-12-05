// 打包前的暂存：按 client.config.json 配置驱动，把运行所需的模块复制到 staging/repo，
// 并在每个模块里安装生产依赖。目标布局与开发态一致（各模块目录平级），后端代码一行不改。
// 用法：node scripts/stage.mjs [--skip-install]
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const clientDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(clientDir, '..');
const stagingRoot = join(clientDir, 'staging');
const stagingRepo = join(stagingRoot, 'repo');
const skipInstall = process.argv.includes('--skip-install');

// 读取 client.config.json 动态决定要打进安装包的模块，避免打包未使用的旧调试模块。
const configPath = join(clientDir, 'client.config.json');
const clientConfig = JSON.parse(readFileSync(configPath, 'utf8'));
const configuredModules = new Set();
for (const service of clientConfig.services ?? []) {
  if (service?.enabled !== false && typeof service?.module === 'string' && service.module.trim()) {
    configuredModules.add(service.module.trim());
  }
}
for (const mod of clientConfig.installModules ?? []) {
  if (typeof mod === 'string' && mod.trim()) configuredModules.add(mod.trim());
}
const MODULES = Array.from(configuredModules);
if (MODULES.length === 0) throw new Error('client.config.json 未声明任何需要暂存的模块');

// 不进入安装包的内容：真实配置、运行数据、测试与依赖目录。
const EXCLUDED_NAMES = new Set([
  '.env', '.data', 'data', 'node_modules', 'test', 'tests', 'dist', 'coverage',
  '.vscode', '.idea', 'shots', 'history-profiles', 'browser-profile',
]);
const EXCLUDED_SUFFIX = ['.sqlite', '.sqlite-shm', '.sqlite-wal', '.log', '.dmp'];

function filter(source) {
  const name = source.split(/[\\/]/).pop();
  if (!name) return true;
  if (EXCLUDED_NAMES.has(name)) return false;
  if (name.startsWith('.env.') && name !== '.env.example') return false;
  if (EXCLUDED_SUFFIX.some((suffix) => name.endsWith(suffix))) return false;
  return true;
}

function copyTree(from, to) {
  if (!existsSync(from)) throw new Error(`缺少要打包的目录：${from}`);
  cpSync(from, to, { recursive: true, filter });
}

function modulePackage(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  } catch {
    return {};
  }
}

function moduleDependencies(dir) {
  return Object.keys(modulePackage(dir).dependencies ?? {});
}

function moduleHasDevDependencies(dir) {
  return Object.keys(modulePackage(dir).devDependencies ?? {}).length > 0;
}

function install(dir, sourceDir) {
  const started = Date.now();
  // 优先走 npm ci --omit=dev（带 --prefer-offline 提速）；若本机离线/代理失败且源目录已有纯生产 node_modules，则安全复用。
  const result = spawnSync('npm ci --omit=dev --prefer-offline --no-audit --no-fund', {
    cwd: dir, shell: true, stdio: 'inherit', windowsHide: true,
  });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  if (result.status === 0) {
    console.log(`  生产依赖已安装（${seconds}s）`);
    return;
  }
  const sourceNodeModules = join(sourceDir, 'node_modules');
  if (existsSync(sourceNodeModules) && !moduleHasDevDependencies(sourceDir)) {
    console.warn(`  npm ci 失败（退出码 ${result.status}），复用本地已有纯生产依赖目录 node_modules…`);
    const copyStart = Date.now();
    cpSync(sourceNodeModules, join(dir, 'node_modules'), { recursive: true });
    console.log(`  已复用本地生产依赖（${((Date.now() - copyStart) / 1000).toFixed(1)}s）`);
    return;
  }
  throw new Error(`npm ci 失败（${dir}，退出码 ${result.status}）`);
}

console.log(`仓库根：${repoRoot}`);
console.log(`暂存目录：${stagingRepo}`);
console.log(`配置模块：${MODULES.join('、')}`);
rmSync(stagingRoot, { recursive: true, force: true });
mkdirSync(stagingRepo, { recursive: true });

for (const module of MODULES) {
  const from = join(repoRoot, ...module.split('/'));
  const to = join(stagingRepo, ...module.split('/'));
  copyTree(from, to);
  const copied = readdirSync(to).length;
  console.log(`复制 ${module}（${copied} 项）`);
}

if (skipInstall) {
  console.log('已跳过依赖安装（--skip-install）。');
} else {
  for (const module of MODULES) {
    const dir = join(stagingRepo, ...module.split('/'));
    if (!existsSync(join(dir, 'package.json'))) continue;
    if (moduleDependencies(dir).length === 0) {
      console.log(`跳过 ${module}：无生产依赖`);
      continue;
    }
    console.log(`安装 ${module} 的生产依赖…`);
    install(dir, join(repoRoot, ...module.split('/')));
  }
}

// 打包前自检：关键入口与静态资源必须在位。
const required = [
  'star-atlas/package.json',
  'star-atlas/src/server.mjs',
  'star-atlas/web/index.html',
];
const missing = required.filter((file) => !existsSync(join(stagingRepo, ...file.split('/'))));
if (missing.length > 0) throw new Error(`暂存目录缺少必要文件：${missing.join('、')}`);
console.log(`暂存完成：${stagingRepo}`);
