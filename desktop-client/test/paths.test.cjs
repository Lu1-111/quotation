const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');
const { resolvePaths } = require('../src/paths.cjs');

const clientDir = path.resolve(__dirname, '..');
const defaultRepoRoot = path.resolve(clientDir, '..');

test('开发态默认路径：仓库根是客户端目录的上一级，数据写进 .data', () => {
  const paths = resolvePaths({ env: {} });
  assert.equal(paths.clientDir, clientDir);
  assert.equal(paths.repoRoot, defaultRepoRoot);
  assert.equal(paths.configPath, path.join(clientDir, 'client.config.json'));
  assert.equal(paths.localConfigPath, path.join(clientDir, 'client.config.local.json'));
  assert.equal(paths.watchdogPath, path.join(clientDir, 'src', 'watchdog-preload.mjs'));
  assert.equal(paths.dataDir, path.join(clientDir, '.data'));
  assert.equal(paths.logDir, path.join(clientDir, '.data', 'logs'));
});

test('STAR_ATLAS_REPO_DIR 与 QUOTATION_REPO_DIR 覆盖开发态仓库根', () => {
  const custom = path.join(os.tmpdir(), 'star-atlas-custom-repo');
  const paths1 = resolvePaths({ env: { STAR_ATLAS_REPO_DIR: custom } });
  assert.equal(paths1.repoRoot, path.resolve(custom));
  assert.equal(paths1.clientDir, clientDir);
  assert.equal(paths1.dataDir, path.join(clientDir, '.data'));

  const legacy = path.join(os.tmpdir(), 'quotation-custom-repo');
  const paths2 = resolvePaths({ env: { QUOTATION_REPO_DIR: legacy } });
  assert.equal(paths2.repoRoot, path.resolve(legacy));
});

test('打包态：仓库根在 resources/repo，数据写进用户目录', () => {
  const resourcesPath = path.join(os.tmpdir(), 'star-atlas-resources');
  const appDataPath = path.join(os.tmpdir(), 'star-atlas-appdata');
  const paths = resolvePaths({ isPackaged: true, resourcesPath, appDataPath, env: { STAR_ATLAS_REPO_DIR: '不应生效', QUOTATION_REPO_DIR: '不应生效' } });
  assert.equal(paths.repoRoot, path.join(resourcesPath, 'repo'));
  assert.equal(paths.dataDir, path.join(appDataPath, 'star-atlas-desktop-client'));
  assert.equal(paths.logDir, path.join(appDataPath, 'star-atlas-desktop-client', 'logs'));
  // 客户端自身资源仍来自安装目录，配置与 watchdog 路径不随打包变化。
  assert.equal(paths.clientDir, clientDir);
  assert.equal(paths.watchdogPath, path.join(clientDir, 'src', 'watchdog-preload.mjs'));
});
