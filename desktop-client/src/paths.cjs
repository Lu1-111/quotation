const path = require('node:path');

// 解析客户端目录、仓库根与运行数据目录。
// 不依赖 Electron，main.cjs 把 app.isPackaged 等信息传进来，单测可以直接调用。
// 开发模式：仓库根是本模块的上一级，数据写进 desktop-client/.data（与其它模块的约定一致）。
// 打包模式：仓库根在 resources/repo，数据写进用户目录，安装目录不需要可写。
function resolvePaths({ isPackaged = false, resourcesPath = '', appDataPath = '', env = process.env } = {}) {
  const clientDir = path.resolve(__dirname, '..');
  const overrideRepoDir = env.STAR_ATLAS_REPO_DIR || env.QUOTATION_REPO_DIR;
  const repoRoot = !isPackaged
    ? (overrideRepoDir ? path.resolve(overrideRepoDir) : path.resolve(clientDir, '..'))
    : path.join(resourcesPath || '', 'repo');
  const dataDir = isPackaged
    ? path.join(appDataPath || '', 'star-atlas-desktop-client')
    : path.join(clientDir, '.data');
  return {
    clientDir,
    repoRoot,
    dataDir,
    logDir: path.join(dataDir, 'logs'),
    watchdogPath: path.join(clientDir, 'src', 'watchdog-preload.mjs'),
    configPath: path.join(clientDir, 'client.config.json'),
    localConfigPath: path.join(clientDir, 'client.config.local.json'),
  };
}

module.exports = { resolvePaths };
