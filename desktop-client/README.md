# 可知星域桌面客户端（desktop-client）

把仓库里已有的本机网页装进一个 Electron 窗口：壳进程按各模块**现有的 npm script 原样**拉起本机服务，主窗口用标签页直接加载 `http://127.0.0.1:<端口>` 页面。各模块的后端代码、`.env`、端口配置一概不改。默认只拉起面向最终用户的**知识星图**（`star-atlas`，3300）；工作台、采集台、正式星图与信息搜索是调试接口，默认停用。

## 这是什么

- 一个 `BrowserWindow`：顶部是壳自绘的固定 44px 标签栏（`shell/`，纯 HTML/CSS/JS），下方内容区由主进程用 `WebContentsView` 摆放真正的业务页面。
- 一个进程监督器（`src/supervisor.cjs`）：按服务清单拉起 / 停止 / 重启本机服务，并做端口与运行环境预检。
- **默认只启动一个服务**：`client.config.json` 里只有 `star-atlas` 处于启用状态，客户端默认只运行知识星图（3300）。`agent`（工作台 3210 / 正式星图 3006 / 采集台 3005）、`search`（3002）与 `agent-api`（3009）默认 `enabled: false`，不启动、不占端口，对应标签页自动隐藏；状态页仍会列出这些服务并标为「已停用」。
- 一个内置「状态」标签：运行环境、每个服务的状态、端口、日志和启停操作都在这一页；依赖安装失败后还会保留「上次安装日志」。
- 壳页面自身不联网：CSP 为 `connect-src 'none'`，无构建步骤、无框架、无外部资源；界面文案全部中文。
- 可打包：`scripts/stage.mjs` 把运行所需模块复制到 `staging/repo`，`electron-builder.yml` 生成 Windows 按用户安装版（NSIS）与 zip 便携包。

## 前置条件

- **Node.js 24+ 与 npm**。模块本身要求 Node 24+；开发模式下 Node 版本不足只会在日志里提示、不会阻断启动，但服务很可能拉不起来。打包版用 Electron 内置的 Node（`ELECTRON_RUN_AS_NODE=1`）。
- **Electron 版本为 45.6.1**（`package.json` 已固定；内置 Node 24.23.0，打包版直接用它跑后端服务）。曾出现过「Electron 启动即退出、无任何输出」的现象，最终定位为**程序所在目录被标记为低完整性（Low integrity）**，与 Electron 版本无关——同一份程序在普通目录正常、在低完整性目录必崩。排查与修复见「常见问题」。若 `node_modules/electron/dist/electron.exe` 缺失，执行 `node node_modules/electron/install.js`。
- **首次运行只需要 `star-atlas` 的依赖**。默认 `installModules` 只有 `star-atlas`，状态页的「安装依赖」会在这个模块目录执行 `npm ci --no-audit --no-fund`（也可以直接 `cd star-atlas && npm ci`），过程可取消。调试服务默认不启动；需要开启时，先按「工作原理」第 1 条把对应模块加进 `installModules` 再点「安装依赖」，或在各模块目录手动执行 `npm ci`。注意：在 `desktop-client` 里执行 `npm install` 只装 Electron / electron-builder，不会安装这些模块的依赖。
- **Electron 二进制缺失**：npm 安装后如果 `node_modules/electron/dist/electron.exe` 不存在，执行下面命令触发二进制下载（当前 Electron 包没有 postinstall）：

  ```bash
  node node_modules/electron/install.js
  ```

- **Electron 下载慢或失败**时用国内镜像：

  ```bash
  # Git Bash
  ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ npm install

  # PowerShell
  $env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"; npm install
  ```

  已经装完包、只缺二进制时，同样先设置 `ELECTRON_MIRROR` 再执行 `node node_modules/electron/install.js`。

- **代理不可用的现象**：如果环境变量 `HTTP_PROXY / HTTPS_PROXY / ALL_PROXY`（以及小写变体）指向一个没有运行的代理，`npm install`、依赖安装和服务的联网功能（知乎同步、模型调用）都会失败。临时去掉再执行：

  ```bash
  # Git Bash
  unset HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy

  # PowerShell
  Remove-Item Env:HTTP_PROXY, Env:HTTPS_PROXY, Env:ALL_PROXY, Env:http_proxy, Env:https_proxy, Env:all_proxy -ErrorAction SilentlyContinue
  ```

  壳页面本身不联网，代理问题只影响安装与服务。

## 启动

```bash
cd desktop-client
npm install   # 只装 Electron / electron-builder；Electron 下载慢见上节镜像设置
npm start     # electron .
```

关闭窗口即退出：客户端会通知各托管服务优雅退出（见「工作原理」），但**不会**动「外部实例」。同一个客户端同时只允许运行一个实例（单实例锁）。

其它脚本：

```bash
npm test                 # node --test test/*.test.cjs，纯 Node 测试，不启动 Electron
npm run smoke            # electron . --smoke，跑一轮无交互自检后退出
npm run stage            # 复制运行模块到 staging/repo 并安装生产依赖（-- --skip-install 可跳过安装）
npm run dist             # stage 后用 electron-builder 生成 Windows 安装包 / zip
```

`npm run smoke` 可选参数通过 `--` 透传，例如：

```bash
npm run smoke -- --tab=atlas --timeout=180000 --capture=./shots/smoke.png --report=./shots/smoke.json
```

`--tab` 要填默认可见的标签（`atlas`，即知识星图）；调试标签只有在对应服务启用后才可用。所有启用服务进入稳定态（`ready` / `external`）、指定标签就绪且截图成功时退出码为 0，否则为 1。

## 标签页一览

| 标签 | 端口 | 默认 | 说明 |
| --- | --- | --- | --- |
| 知识星图 | 3300 | 开（用户端） | `star-atlas/` 主前端，**唯一面向最终用户的页面**（星图首页与工作台入口） |
| 正式星图 | 3006 | 关（调试） | `agent/` 的知乎 OAuth 正式入口；启用 `agent` 服务后标签自动出现，与工作台由同一条 `serve:workbench:starfield` 命令一并带起 |
| 工作台 | 3210 | 关（调试） | `agent/` 的 AI 工作台；启用 `agent` 服务后标签自动出现 |
| 采集台 | 3005 | 关（调试） | `agent/` 内置的采集服务页面（`data-collection-service/` 由 agent 作为采集组件拉起，不是独立服务项）；启用 `agent` 服务后标签自动出现 |
| 信息搜索 | 3002 | 关（调试） | `information-search/`；启用 `search` 服务后标签自动出现 |
| 状态 | — | 内置 | 客户端自身状态页：运行环境、服务启停、端口、日志 |

默认可见的只有「知识星图」与「状态」两个标签。标签是否显示由所属服务的 `enabled` 决定：`agent`、`search` 默认停用，所以正式星图 / 工作台 / 采集台 / 信息搜索的标签都不出现，这些服务也不会被启动或做端口预检。状态页仍会列出它们并标为「已停用」。

`agent` 是一个单一的多端口服务，同一进程负责 3210 / 3006 / 18775 / 3005；启用后正式星图 / 工作台 / 采集台三个标签共用这个进程（18775 只是正式星图的兼容地址，没有标签）。`agent-api`（3009，`agent/` 的 `/v1` HTTP 接口）默认也停用，没有对应标签。

标签左侧圆点表示该页状态：暗灰＝未开始（idle）、灰色呼吸＝等待服务、蓝色＝页面加载中、绿色＝就绪、红色＝出错。「状态」标签的圆点表示整体健康度（停用的服务不参与判断）：全部 `ready` / `external` 才亮绿；有崩溃 / 失败 / 端口冲突 / 缺依赖时变红；其余情况为琥珀色呼吸。

## 工作原理

1. **原样拉起**：监督器读取服务清单，从各模块 `package.json` 解析现有 npm script（支持 `node <选项> <入口> <参数>` 形态；含 shell 元字符或无法解析时回退到配置里的 `command` 数组），工作目录就是模块目录。`.env`、端口、数据位置全部保持原样，客户端只负责「拉起 + 盯着 + 停止」。**默认只启动 `star-atlas`（知识星图，3300）**：`client.config.json` 里 `agent`、`search`、`agent-api` 都是 `enabled: false`，监督器不会拉起它们，也不做端口预检，对应标签页自动隐藏。需要调试接口时，在自己的 `client.config.local.json` 里按 id 覆盖（`services` / `tabs` 都是**数组**），例如只开启 `agent`：

   ```json
   {
     "services": [{ "id": "agent", "enabled": true }],
     "installModules": ["information-search", "data-collection-service", "legacy/data-collection", "agent", "star-atlas"]
   }
   ```

   开启 `agent` 后，正式星图（3006）、工作台（3210）、采集台（3005）三个标签会一起出现；信息搜索再加 `{ "id": "search", "enabled": true }`，`agent-api` 没有对应标签。`installModules` 是数组整体覆盖（不按 id 合并），所以要把 `star-atlas` 一起列上。开启调试服务前还要安装这些模块的依赖：状态页「安装依赖」会按 `installModules` 逐个执行 `npm ci`，也可以在各模块目录手动执行。
2. **优雅停服**：托管服务启动时通过 `--import` 注入 `src/watchdog-preload.mjs`。监督器停止服务或退出时经 IPC 发送 `{ type: 'stop' }`，预载脚本收到后转成 `SIGTERM`，触发服务自己注册的 SIGTERM 处理器走正常关闭流程（关数据库、取消任务、释放采集档案锁）；没有信号处理器的服务由兜底定时器（默认 10 秒）强制退出。Windows 上服务以 `detached` 子进程启动，脱离父进程的 kill-on-close Job Object：客户端崩溃或被强杀时，IPC 通道断开（`disconnect`）会走同一条优雅停服路径。**没有心跳 / ping 机制。**
3. **导航策略**：项目服务与本机端口、以及 `inAppExternalOrigins`（默认知乎 OAuth 的 `https://openapi.zhihu.com`）留在窗口内；其它外部链接交给系统浏览器；`file:`、`javascript:`、带用户名密码的地址一律拒绝。OAuth 必须在可见窗口里完成登录确认。
4. **端口被占**：只有启用的服务会做端口预检。预检发现端口被占时先判断占用者——如果是本项目的另一个实例，直接复用并在状态页标为「外部实例」（客户端退出后不会关闭它）；如果是别的程序，该服务报「端口冲突」并显示被占用的端口号（不做占用进程查询）。默认只预检知识星图的 3300。
5. **标签视图常驻**：标签切换只挂载 / 摘除 `WebContentsView`，不销毁页面，SSE 与定时器不会断。`tabs[].keepAlive` 控制隐藏标签是否禁用 Chromium 后台节流（默认 `true`＝保持运行）。标签从不可用恢复为可用时，主进程会自动重新加载对应视图；页面进入错误态时主进程会摘除内容视图，露出壳的错误层，壳里的「重试」会先重启服务、再请求重载。
6. **单实例**：第二个实例会直接退出并聚焦已有窗口，避免两个客户端同时管同一批端口与数据目录。

## 配置

- `client.config.json`：客户端配置模板（标准 JSON，无注释）。主要字段：
  - `services[]`：`id`、`title`、`module`、`script`（或 `command` 数组）、`primaryPort`、`ports`、`enabled`、`required`、`envDefaults`。
  - `installModules[]`：状态页「安装依赖」逐模块执行 `npm ci` 的目录。默认只有 `star-atlas`。
  - `tabs[]`：`id`、`title`、`url`、`service`、`keepAlive`。**`keepAlive` 默认 `true`**，即隐藏标签禁用后台节流；设为 `false` 后允许 Chromium 对后台标签做节流。服务停用时标签仍保留在配置里，只是不显示。
  - `inAppExternalOrigins[]`、`extraManagedOrigins[]`、`loopbackDefaults`、`startup`（健康检查超时、轮询间隔、重启策略等）。
- `client.config.local.json`：本机私有覆盖（不提交）。`services` 与 `tabs` 都是**数组**，按 `id` 逐字段合并；其它键（包括 `installModules`）直接整体覆盖，数组不会追加。开启调试接口的完整示例见「工作原理」第 1 条；只调整标签行为时可以只写 `tabs`，例如让知识星图保持后台不节流：

  ```json
  {
    "tabs": [{ "id": "atlas", "keepAlive": true }]
  }
  ```

- **回环默认值**：对未自行配置监听地址的服务，客户端默认注入 `STAR_ATLAS_HOST=127.0.0.1` 之类的回环默认值，避免服务意外监听到局域网；你在 `.env` 里已经配置了监听地址时，以你的配置为准。想整体关闭这层默认值，把配置中的 `loopbackDefaults` 设为 `false`。

## 常见问题

- **为什么看不到正式星图 / 工作台 / 采集台？** 它们是 `agent` 服务的**调试接口**（3006 / 3210 / 3005），默认 `enabled: false`，客户端不会启动它们，对应标签也不会出现；信息搜索（3002）同理，`agent-api`（3009）默认停用且没有标签。默认只有「知识星图」（3300）与「状态」两个标签。需要时在 `client.config.local.json` 里按 id 开启（`services` 是数组），并把对应模块加进 `installModules` 安装依赖，写法见「工作原理」第 1 条。
- **端口冲突怎么办？** 状态页会显示被占用的端口号和服务错误。用 `netstat -ano | findstr :3300`（端口换成对应的）确认占用情况，关闭占用程序再「启动」；如果占用者其实是本项目旧实例，可以先关掉它，或直接用「外部实例」复用。默认只会预检知识星图的 3300；调试服务的端口冲突要先启用对应服务才会遇到。
- **退出后还有进程残留？** 托管服务不该残留（IPC 停服 + `disconnect` 兜底）；状态页标为「外部实例」的进程是客户端启动前就在运行的，客户端退出不会关闭它，需要时请自行处理。
- **`PROFILE_BUSY`？** 这是采集模块自身的**采集档案锁**（`operation.lock`），不是客户端加的锁。默认配置不启动采集相关服务，通常在开启 `agent` 调试服务并运行采集后才会遇到。通常是上一次采集浏览器或采集进程没有退干净；确认没有残留进程后，按采集模块 README 处理（在采集模块目录执行 `npm run cli -- worker unlock --yes`，以该模块 README 为准）。客户端不会修改这些数据。
- **Electron 启动即退出（退出码 3 / `0x80000003`）？** 最常见的原因是**程序所在目录被安全软件或沙箱标记为低完整性（Low integrity）**——Chromium 的沙箱无法从低完整性目录启动子进程，会在启动早期断言退出。在命令行执行 `icacls "<客户端目录>"`，如果末尾出现 `Mandatory Label\Low Mandatory Level`，就属于这种情况：把程序安装/解压到用户目录（安装版默认在 `%LOCALAPPDATA%\Programs`，不受影响），或确认后执行 `icacls "<客户端目录>" /setintegritylevel (OI)(CI)Medium /T /C /Q` 把该目录恢复为中等完整性，再重新启动。已实测：同一份 Electron 程序在低完整性目录必崩、改为中等完整性后立即正常。
  其它排查：确认 `node_modules/electron/package.json` 的版本为 45.6.1；若 `node_modules/electron/dist/electron.exe` 不存在，执行 `node node_modules/electron/install.js`（国内网络可设 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`）。`--disable-breakpad`、`--no-sandbox` 只用于诊断，正常使用不要长期关闭沙箱。
- **安装包放在桌面里运行，装完却找不到程序？** 低完整性目录里的程序会成为低完整性进程，**无法向 `%LOCALAPPDATA%` 等中等完整性位置写入**，安装会静默失败（桌面可能留下一个指向不存在程序的快捷方式，开始菜单和安装目录都没有）。请先把 `star-atlas-desktop-setup-*.exe` 复制到桌面以外的目录（例如「下载」目录或 `C:\`）再运行；zip 便携包同理，解压到桌面以外再使用。
- **缺少依赖？** 状态页顶部的提示条会列出缺依赖的服务，点「安装依赖」逐模块执行 `npm ci`；安装过程中可「取消安装」。安装结束后仍缺依赖时，提示条会保留「上次安装日志」（最近 120 行，可展开、等宽字体、可滚动），并提示按本 README 的代理说明检查网络。
- **安装成功了吗？** 安装结束后主进程会自动拉起仍缺依赖的服务；提示条会短暂显示「依赖已安装，正在启动服务…」后消失。
- **联网功能失败？** 先检查是不是环境里的代理没有在运行（见「前置条件」），去掉代理变量后重启对应服务。
- **登录需要本人操作**：开启 `agent` 调试服务后，采集台会弹出一个**可见的 Edge 窗口**，由你本人完成知乎登录，客户端不会代替输入账号密码；正式星图的知乎 OAuth 也在客户端窗口内完成，回调会自动回到原页面。

## 目录结构

```
desktop-client/
├─ package.json              # 客户端依赖与脚本（start / smoke / test / stage / dist）
├─ package-lock.json
├─ electron-builder.yml      # Windows 安装包配置（NSIS + zip）
├─ client.config.json        # 服务清单与客户端配置模板
├─ client.config.local.json  # 可选：本机私有覆盖（不提交）
├─ .gitignore                # 忽略 node_modules / dist / staging / .data 等
├─ shell/                    # 壳页面：标签栏 + 状态页（纯 HTML/CSS/JS，无构建）
│  ├─ index.html
│  ├─ shell.css
│  ├─ shell.js
│  └─ mock.js                # 浏览器预览假桥（?mock=1 时生效）
├─ src/
│  ├─ main.cjs               # Electron 主进程入口、IPC、日志
│  ├─ windows.cjs            # 主窗口、标签页与内容视图摆放
│  ├─ supervisor.cjs         # 服务进程监督器
│  ├─ preflight.cjs          # Node / 采集浏览器 / 端口预检、依赖安装
│  ├─ manifest.cjs           # 服务清单与配置合并
│  ├─ navigation-policy.cjs  # 窗口内 / 系统浏览器导航策略
│  ├─ preload.cjs            # 壳页面桥（window.desktop）
│  ├─ watchdog-preload.mjs   # 托管服务的优雅停服预载
│  └─ paths.cjs              # 路径解析
├─ scripts/
│  └─ stage.mjs              # 打包前暂存模块与生产依赖
├─ test/                     # node --test 测试与 fixtures/
├─ staging/                  # npm run stage 生成（不提交）
├─ dist/                     # npm run dist 生成（不提交）
└─ .data/                    # 运行期数据：Electron 用户数据与 logs/（不提交）
```

运行日志：开发模式在 `.data/logs/desktop-client.log`，打包版在用户数据目录 `star-atlas-desktop-client/logs/desktop-client.log`（超过约 2MB 轮转为 `.1`）。状态页的「打开日志目录」由主进程直接打开该目录。

## 附：壳页面单独预览

不启动客户端、只想看壳界面（标签栏与状态页）时，用浏览器打开：

```
desktop-client/shell/index.html?mock=1
```

（`file://` 也可用；如果浏览器限制本地脚本，可用任意静态文件服务器托管 `shell/` 目录。）

`mock.js` 会注入一份实现同一契约的假数据，贴近默认配置：知识星图（`star-atlas`，3300）已就绪，`agent`（调试：智能体工作台 · 正式星图）、`search`（调试：信息搜索）、`agent-api`（调试：智能体 /v1 接口）为「已停用」，所以标签栏默认只显示「知识星图」与「状态」。另有若干只用于展示状态的「预览样例」服务（缺少依赖、外部实例、启动中、已崩溃、启动失败、端口冲突、已停止、正在停止），并保留一条隐藏的 error 标签用于检查错误面板；这样状态页能同时看到全部 10 种服务状态与 5 种端口状态。页面加载 3 秒后会自动开始一次依赖安装，约 3 秒后失败结束并保留日志；之后再点「安装依赖」演示成功。Electron 里真实桥 `window.desktop` 存在时，假桥完全不生效。
