// 划词「光束捕获」悬浮胶囊控制器：
// - 监听文章正文容器内的 mouseup / keyup / 去抖 selectionchange
// - 选区长度在 4..600 字且完全位于正文容器内时，于选区顶中点（顶部空间不足 110px 自动下翻）展现深空液态玻璃浮条
// - 自动提取前后各 40 字上下文（beforeContext / afterContext），供后端精准锚定长文段落

const MIN_SELECTION_LEN = 4;
const MAX_SELECTION_LEN = 600;
const CONTEXT_RADIUS = 40;
const TOP_FLIP_THRESHOLD_PX = 110;
const VIEWPORT_MARGIN_PX = 12;
const SELECTION_DEBOUNCE_MS = 120;

const EXCLUDED_SELECTOR =
  'button, input, textarea, select, [contenteditable="true"], .pioneer-read-complete-bar, .reader-article-foot, .beam-popover';

const ACTIONS = [
  { id: 'explain', icon: '✦', label: '释义破雾' },
  { id: 'deep', icon: '◈', label: '深究脉络' },
  { id: 'verify', icon: '🌐', label: '联网查证' },
  { id: 'ask', icon: '⌖', label: '捕获追问' },
];

function isElementVisible(el) {
  if (!el || !el.isConnected) return false;
  if (el.hidden) return false;
  if (el.closest?.('[hidden]')) return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function getElementFromNode(node) {
  if (!node) return null;
  return node.nodeType === 1 ? node : node.parentElement;
}

function isInsideExcludedControl(node, boundaryEl) {
  let cur = getElementFromNode(node);
  while (cur && cur !== boundaryEl) {
    if (cur.matches?.(EXCLUDED_SELECTOR)) return true;
    cur = cur.parentElement;
  }
  return false;
}

/**
 * 提取选区前后各 radius 字作为锚定上下文（跨内联标签安全）
 * @param {HTMLElement} containerEl
 * @param {Range} range
 * @param {number} radius
 * @returns {{ beforeContext: string, afterContext: string }}
 */
function extractSurroundingContext(containerEl, range, radius = CONTEXT_RADIUS) {
  try {
    const beforeRange = document.createRange();
    beforeRange.selectNodeContents(containerEl);
    beforeRange.setEnd(range.startContainer, range.startOffset);
    const beforeAll = beforeRange.toString().replace(/\s+/g, ' ').trim();
    const beforeContext = beforeAll.length > radius ? beforeAll.slice(-radius) : beforeAll;

    const afterRange = document.createRange();
    afterRange.selectNodeContents(containerEl);
    afterRange.setStart(range.endContainer, range.endOffset);
    const afterAll = afterRange.toString().replace(/\s+/g, ' ').trim();
    const afterContext = afterAll.length > radius ? afterAll.slice(0, radius) : afterAll;

    return { beforeContext, afterContext };
  } catch {
    return { beforeContext: '', afterContext: '' };
  }
}

function getSelectionRect(range) {
  const rect = range.getBoundingClientRect();
  if (rect && (rect.width > 0 || rect.height > 0)) {
    return rect;
  }
  const rects = range.getClientRects?.();
  if (rects && rects.length > 0) {
    for (const r of rects) {
      if (r.width > 0 || r.height > 0) return r;
    }
  }
  return null;
}

/**
 * 创建文章正文划词浮条控制器
 * @param {{
 *   hostEl?: HTMLElement | null,
 *   onAction?: (payload: {
 *     scope: any,
 *     action: 'explain' | 'deep' | 'verify' | 'ask',
 *     text: string,
 *     beforeContext: string,
 *     afterContext: string
 *   }) => void
 * }} [options]
 */
export function createSelectionAskPopover({ hostEl, onAction } = {}) {
  const host = hostEl || document.getElementById('galaxy') || document.body;
  let popover =
    host.querySelector?.('#readerSelectionPopover') ||
    document.getElementById('readerSelectionPopover');

  if (!popover) {
    popover = document.createElement('div');
    popover.id = 'readerSelectionPopover';
    host.appendChild(popover);
  } else if (popover.parentElement !== host) {
    host.appendChild(popover);
  }

  popover.className = 'beam-popover';
  popover.setAttribute('role', 'toolbar');
  popover.setAttribute('aria-label', '选中星文快捷操作');
  popover.hidden = true;

  // 构建 4 枚液态玻璃指令按钮 + 底边琥珀聚焦光丝 + 菱形指向角
  popover.innerHTML = '';
  const actionsWrap = document.createElement('div');
  actionsWrap.className = 'beam-popover-actions';
  for (const act of ACTIONS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `beam-popover-btn is-${act.id}`;
    btn.dataset.action = act.id;
    const iconSpan = document.createElement('span');
    iconSpan.className = 'beam-popover-icon';
    iconSpan.setAttribute('aria-hidden', 'true');
    iconSpan.textContent = act.icon;
    const labelSpan = document.createElement('span');
    labelSpan.className = 'beam-popover-label';
    labelSpan.textContent = act.label;
    btn.append(iconSpan, labelSpan);
    actionsWrap.appendChild(btn);
  }

  const rail = document.createElement('span');
  rail.className = 'beam-popover-rail';
  rail.setAttribute('aria-hidden', 'true');

  const caret = document.createElement('span');
  caret.className = 'beam-popover-caret';
  caret.setAttribute('aria-hidden', 'true');

  popover.append(actionsWrap, rail, caret);

  /** @type {Map<HTMLElement, { getScope: () => any, onMouseUp: () => void, onKeyUp: () => void, onScroll: () => void }>} */
  const attached = new Map();
  let currentPayload = null;
  let selectionTimer = null;
  let globalBound = false;

  function clearTimer() {
    if (selectionTimer !== null) {
      clearTimeout(selectionTimer);
      selectionTimer = null;
    }
  }

  function hide() {
    clearTimer();
    currentPayload = null;
    popover.hidden = true;
    popover.classList.remove('is-below', 'is-visible');
  }

  function isVisible() {
    return !popover.hidden;
  }

  function positionPopover(rect) {
    popover.hidden = false;
    popover.style.visibility = 'hidden';
    popover.classList.remove('is-below');

    const popW = popover.offsetWidth || 356;
    const popH = popover.offsetHeight || 42;
    const vw = window.innerWidth || document.documentElement.clientWidth || 1024;
    const vh = window.innerHeight || document.documentElement.clientHeight || 768;

    const anchorCenterX = rect.left + rect.width / 2;
    const clampedLeft = Math.max(
      VIEWPORT_MARGIN_PX,
      Math.min(vw - popW - VIEWPORT_MARGIN_PX, anchorCenterX - popW / 2),
    );
    const caretX = Math.max(18, Math.min(popW - 18, anchorCenterX - clampedLeft));

    const placeBelow = rect.top < TOP_FLIP_THRESHOLD_PX;
    let top;
    if (placeBelow) {
      top = Math.min(vh - popH - VIEWPORT_MARGIN_PX, rect.bottom + 10);
      popover.classList.add('is-below');
    } else {
      top = Math.max(VIEWPORT_MARGIN_PX, rect.top - popH - 10);
    }

    popover.style.left = `${Math.round(clampedLeft)}px`;
    popover.style.top = `${Math.round(top)}px`;
    popover.style.setProperty('--caret-x', `${Math.round(caretX)}px`);
    popover.style.visibility = '';
    popover.classList.add('is-visible');
  }

  function evaluateSelection(preferredContainer = null) {
    if (attached.size === 0) {
      hide();
      return;
    }

    const sel = window.getSelection?.();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      hide();
      return;
    }

    const range = sel.getRangeAt(0);
    let matchedEl = null;
    let matchedMeta = null;

    const tryMatch = (el, meta) => {
      if (!isElementVisible(el)) return false;
      if (!el.contains(range.startContainer) || !el.contains(range.endContainer)) return false;
      if (isInsideExcludedControl(range.startContainer, el)) return false;
      if (isInsideExcludedControl(range.endContainer, el)) return false;
      matchedEl = el;
      matchedMeta = meta;
      return true;
    };

    if (preferredContainer && attached.has(preferredContainer)) {
      tryMatch(preferredContainer, attached.get(preferredContainer));
    }
    if (!matchedEl) {
      for (const [el, meta] of attached.entries()) {
        if (tryMatch(el, meta)) break;
      }
    }

    if (!matchedEl || !matchedMeta) {
      hide();
      return;
    }

    const text = sel.toString().replace(/\s+/g, ' ').trim();
    if (text.length < MIN_SELECTION_LEN || text.length > MAX_SELECTION_LEN) {
      hide();
      return;
    }

    const rect = getSelectionRect(range);
    if (!rect) {
      hide();
      return;
    }

    // 若选区已完全滚出正文视口外则不显示
    const containerRect = matchedEl.getBoundingClientRect();
    if (rect.bottom < containerRect.top || rect.top > containerRect.bottom) {
      hide();
      return;
    }

    const contextHost = matchedEl.querySelector?.('.reader-article-body') || matchedEl;
    const contextRoot =
      contextHost.contains(range.startContainer) && contextHost.contains(range.endContainer)
        ? contextHost
        : matchedEl;
    const { beforeContext, afterContext } = extractSurroundingContext(
      contextRoot,
      range,
      CONTEXT_RADIUS,
    );

    const scope = typeof matchedMeta.getScope === 'function' ? matchedMeta.getScope() : null;
    currentPayload = {
      scope,
      text,
      beforeContext,
      afterContext,
    };
    positionPopover(rect);
  }

  function scheduleEvaluate(preferredContainer = null) {
    clearTimer();
    selectionTimer = setTimeout(() => {
      selectionTimer = null;
      evaluateSelection(preferredContainer);
    }, SELECTION_DEBOUNCE_MS);
  }

  // mousedown 中 preventDefault 防止点击浮条按钮时浏览器清掉选区
  function onPopoverMouseDown(e) {
    e.preventDefault();
  }

  function onPopoverClick(e) {
    const btn = e.target?.closest?.('.beam-popover-btn[data-action]');
    if (!btn || !currentPayload) return;
    const action = btn.dataset.action;
    const payload = {
      scope: currentPayload.scope,
      action,
      text: currentPayload.text,
      beforeContext: currentPayload.beforeContext,
      afterContext: currentPayload.afterContext,
    };
    hide();
    if (typeof onAction === 'function') {
      onAction(payload);
    }
  }

  function onDocumentSelectionChange() {
    scheduleEvaluate(null);
  }

  function onDocumentPointerDown(e) {
    if (popover.hidden) return;
    if (popover.contains(e.target)) return;
    hide();
  }

  function onWindowResize() {
    if (!popover.hidden) hide();
  }

  function bindGlobals() {
    if (globalBound) return;
    globalBound = true;
    popover.addEventListener('mousedown', onPopoverMouseDown);
    popover.addEventListener('click', onPopoverClick);
    document.addEventListener('selectionchange', onDocumentSelectionChange);
    document.addEventListener('mousedown', onDocumentPointerDown, true);
    window.addEventListener('resize', onWindowResize);
  }

  function unbindGlobals() {
    if (!globalBound) return;
    globalBound = false;
    popover.removeEventListener('mousedown', onPopoverMouseDown);
    popover.removeEventListener('click', onPopoverClick);
    document.removeEventListener('selectionchange', onDocumentSelectionChange);
    document.removeEventListener('mousedown', onDocumentPointerDown, true);
    window.removeEventListener('resize', onWindowResize);
  }

  function attach(articleScrollEl, getScope) {
    if (!articleScrollEl) return;
    if (attached.has(articleScrollEl)) {
      detach(articleScrollEl);
    }

    const onMouseUp = () => {
      // 延迟至下一宏任务以读取浏览器最终落定的选区状态
      clearTimer();
      selectionTimer = setTimeout(() => {
        selectionTimer = null;
        evaluateSelection(articleScrollEl);
      }, 16);
    };

    const onKeyUp = (e) => {
      if (e.key === 'Shift' || e.shiftKey || e.key.startsWith('Arrow')) {
        scheduleEvaluate(articleScrollEl);
      }
    };

    const onScroll = () => {
      if (!popover.hidden) hide();
    };

    articleScrollEl.addEventListener('mouseup', onMouseUp);
    articleScrollEl.addEventListener('keyup', onKeyUp);
    articleScrollEl.addEventListener('scroll', onScroll, { passive: true });

    attached.set(articleScrollEl, { getScope, onMouseUp, onKeyUp, onScroll });
    bindGlobals();
  }

  function detach(articleScrollEl) {
    if (!articleScrollEl || !attached.has(articleScrollEl)) return;
    const meta = attached.get(articleScrollEl);
    articleScrollEl.removeEventListener('mouseup', meta.onMouseUp);
    articleScrollEl.removeEventListener('keyup', meta.onKeyUp);
    articleScrollEl.removeEventListener('scroll', meta.onScroll);
    attached.delete(articleScrollEl);
    if (attached.size === 0) {
      hide();
      unbindGlobals();
    }
  }

  return {
    attach,
    detach,
    hide,
    isVisible,
  };
}
