// 导航策略：标签页内只加载本项目服务与白名单来源，其余 http(s) 交给系统浏览器，
// file:/javascript:/带凭据的地址一律拒绝（Electron 里这类地址是常见的越权入口）。
function createNavigationPolicy({ managedOrigins = [], inAppExternalOrigins = [] } = {}) {
  const normalize = (origin) => {
    try { return new URL(String(origin)).origin; } catch { return null; }
  };
  const managed = new Set(managedOrigins.map(normalize).filter(Boolean));
  const inAppExternal = new Set(inAppExternalOrigins.map(normalize).filter(Boolean));

  function classify(url) {
    let parsed;
    try { parsed = new URL(String(url)); } catch { return 'deny'; }
    if (!['http:', 'https:'].includes(parsed.protocol)) return 'deny';
    // 带用户名密码的地址会把凭据发往任意主机，拒绝在客户端内打开。
    if (parsed.username || parsed.password) return 'deny';
    const origin = parsed.origin;
    if (managed.has(origin) || inAppExternal.has(origin)) return 'in-app';
    return 'external';
  }

  return {
    classify,
    // 严格属于「本项目服务」的地址（不含知乎 OAuth 这类在应用内展示的外部白名单）。
    isManaged: (url) => {
      try { return managed.has(new URL(String(url)).origin); } catch { return false; }
    },
  };
}

module.exports = { createNavigationPolicy };
