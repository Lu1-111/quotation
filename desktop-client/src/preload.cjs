// 可知星域桌面客户端 · 壳页面预加载桥
// 运行在 sandbox: true + contextIsolation: true 的渲染进程里，
// 只允许 require('electron') 的 contextBridge 与 ipcRenderer。
// 这里不做任何业务逻辑：把 window.desktop 暴露给 shell/ 页面，
// 频道名与 README、主进程实现共用同一份契约。

'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// 订阅主进程推送；单个回调抛错不影响其它监听者，也不影响主进程。
function subscribe(channel, callback) {
  if (typeof callback !== 'function') return () => {};
  const listener = (_event, payload) => {
    try {
      callback(payload);
    } catch (err) {
      console.error('[desktop] 订阅回调出错：', err);
    }
  };
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

// 沙箱渲染进程里的 process 是子集，读环境变量时兜一层。
function readAppVersion() {
  try {
    return process.env && process.env.DESKTOP_APP_VERSION
      ? String(process.env.DESKTOP_APP_VERSION)
      : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

contextBridge.exposeInMainWorld('desktop', {
  // ---- 常量 ----
  platform: process.platform,
  appVersion: readAppVersion(),

  // ---- 服务快照 ----
  getSnapshot: () => ipcRenderer.invoke('desktop:snapshot'),
  onUpdate: (callback) => subscribe('desktop:update', callback),

  // ---- 标签页界面状态 ----
  getUiState: () => ipcRenderer.invoke('desktop:ui-state'),
  onUiState: (callback) => subscribe('desktop:ui-state', callback),

  // ---- 服务操作：action ∈ 'start' | 'stop' | 'restart' ----
  serviceAction: (id, action) => ipcRenderer.invoke('desktop:service-action', id, action),
  installDependencies: () => ipcRenderer.invoke('desktop:install-deps'),
  cancelInstallDependencies: () => ipcRenderer.invoke('desktop:install-deps-cancel'),

  // ---- 打开外部资源 ----
  openExternal: (url) => ipcRenderer.invoke('desktop:open-external', url),
  openInBrowser: (url) => ipcRenderer.invoke('desktop:open-in-browser', url),
  // 无参数：主进程固定打开日志目录（paths.logDir），渲染进程无法诱导打开任意路径。
  openLogsDir: () => ipcRenderer.invoke('desktop:open-logs-dir'),

  // ---- 标签与导航 ----
  selectTab: (id) => ipcRenderer.invoke('desktop:select-tab', id),
  inspectBrowser: () => ipcRenderer.invoke('desktop:inspect-browser'),
  getApiConfig: () => ipcRenderer.invoke('desktop:get-api-config'),
  saveApiConfig: (payload) => ipcRenderer.invoke('desktop:save-api-config', payload),
  testApiConfig: (payload) => ipcRenderer.invoke('desktop:test-api-config', payload),
  navigate: (direction) => ipcRenderer.send('desktop:navigate', direction),
  // 非法高度直接忽略（不要转成 0 再发出去，避免主进程把顶栏压到最小值）。
  setBarHeight: (height) => {
    if (typeof height !== 'number' || !Number.isFinite(height) || height <= 0) return;
    ipcRenderer.send('desktop:bar-height', height);
  },
});
