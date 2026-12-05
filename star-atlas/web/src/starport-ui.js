// 星港档案 / STARPORT ARCHIVE — 选项 UI 统一增强器
// 将全站所有静态与动态生成的选项按钮统一为预设方案 A 的结构：
// 左侧 5px 实心方点 (.sp-dot) + 外置 -3px 四角 L 形收拢角标 (.sp-corners > i*4)

const OPTION_SELECTOR = [
  '.galaxy-reset',
  '.galaxy-motion',
  '.galaxy-back',
  '.node-card-collapse',
  '.warp-select-btn',
  '.reader-pill-btn',
  '.frontier-chip-btn',
  '.frontier-submit-btn',
  '.submap-rename-btn',
  '.move-target-item',
  '.psurvey-opt',
  '.pioneer-primary-btn',
  '.pioneer-ignite-btn',
  '.auth-primary',
  '.auth-resend-btn',
  '.auth-temp',
  '.api-gate-btn',
  '.story-notice-btn',
  '.topbar-workbench-btn',
  '.intro-skip',
  '.drawer-btn',
  '.rc-preset-chip',
  '.rc-web-opt',
  '.rc-copy-btn',
  '.rc-retry-btn',
].join(',');

const PRIMARY_SELECTOR = [
  '.primary-pill',
  '#galaxyFrontierBtn',
  '.fold-notice-pill',
  '.ks-warp-btn',
  '.warp-select-btn',
  '.frontier-submit-btn',
  '.pioneer-primary-btn',
  '.pioneer-ignite-btn',
  '.reader-pill-btn.accent',
  '.api-gate-btn.primary',
  '.auth-primary',
  '.story-notice-btn.primary',
  '.drawer-btn.primary',
].join(',');

const NO_DOT_SELECTOR = '.move-target-item';

// 剥离旧按钮文字前导的装饰图标（↺ / ✦ / ↻ / +），统一换为方案 A 的 5px 方点
const LEADING_ICON_RE = /^\s*[↺✦↻+✎]\s*/u;

function cleanLeadingGlyph(btn) {
  for (const node of btn.childNodes) {
    if (node.nodeType === Node.TEXT_NODE && node.nodeValue.trim()) {
      node.nodeValue = node.nodeValue.replace(LEADING_ICON_RE, '');
      break;
    }
  }
}

function upgradeButton(btn) {
  if (!(btn instanceof HTMLElement)) return;
  btn.classList.add('sp-opt');
  if (btn.matches(PRIMARY_SELECTOR)) {
    btn.classList.add('sp-opt--primary');
  }

  // 若按钮文本被 JS 重赋（例如 toggle 暂停动态 -> 恢复动态，或跃迁文案更新），补回角标与方点
  if (!btn.querySelector(':scope > .sp-corners')) {
    cleanLeadingGlyph(btn);
    if (!btn.matches(NO_DOT_SELECTOR) && !btn.querySelector(':scope > .sp-dot')) {
      const dot = document.createElement('span');
      dot.className = 'sp-dot';
      dot.setAttribute('aria-hidden', 'true');
      btn.prepend(dot);
    }
    const corners = document.createElement('span');
    corners.className = 'sp-corners';
    corners.setAttribute('aria-hidden', 'true');
    corners.innerHTML = '<i></i><i></i><i></i><i></i>';
    btn.prepend(corners);
  }
}

function scanAndUpgrade(root = document) {
  if (root instanceof HTMLElement && root.matches(OPTION_SELECTOR)) {
    upgradeButton(root);
  }
  const list = root.querySelectorAll ? root.querySelectorAll(OPTION_SELECTOR) : [];
  for (const btn of list) {
    upgradeButton(btn);
  }
}

function initStarportOptions() {
  scanAndUpgrade(document);

  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (m.type === 'childList') {
        if (m.target instanceof HTMLElement && m.target.matches(OPTION_SELECTOR)) {
          // 按钮内部 textContent 被重写时，重新注入方点与外置角标
          if (!m.target.querySelector(':scope > .sp-corners')) {
            upgradeButton(m.target);
          }
        }
        for (const added of m.addedNodes) {
          if (added instanceof HTMLElement) {
            scanAndUpgrade(added);
          }
        }
      }
    }
  });

  observer.observe(document.body, {
    childList: true,
    subtree: true,
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initStarportOptions, { once: true });
} else {
  initStarportOptions();
}
