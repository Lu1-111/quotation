// 伴读侧栏安全 Markdown 渲染器（纯函数无 DOM 依赖，支持流式未闭合围栏代码块与严防 XSS）：
// - 先隔离围栏代码块并全量转义，再对非代码正文全量 escapeHtml 后执行受限块级/行内语法转换
// - 严格限制外链协议仅允许 http: / https:，彻底拦截 javascript:/data:/vbscript:/file:/协议相对路径与实体混淆

const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const ENTITY_OBFUSCATION_RE = /(?:&#\d+;|&#x[0-9a-f]+;|&(?:colon|tab|newline|apos|quot|lt|gt);)/i;
const FENCE_OPEN_RE = /^[ \t]*```([A-Za-z0-9_+-]*)[ \t]*$/;
const FENCE_CLOSE_RE = /^[ \t]*```[ \t]*$/;
const HEADING_RE = /^[ \t]*#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/;
const HR_RE = /^[ \t]*(?:---+|\*\*\*+|___+)[ \t]*$/;
const BLOCKQUOTE_RE = /^[ \t]*>[ \t]?(.*)$/;
const UL_ITEM_RE = /^[ \t]*[-*][ \t]+(.+)$/;
const OL_ITEM_RE = /^[ \t]*\d+[.)][ \t]+(.+)$/;

const INLINE_CODE_RE = /`([^`\n]+)`/g;
const INLINE_LINK_RE = /\[([^\[\]\n]+)\]\(([^)\s]+(?:\([^)\s]*\)[^)\s]*)*)\)/g;
const BOLD_RE = /\*\*([^*\n]+(?:\*(?!\*)[^*\n]*)*)\*\*/g;
const ITALIC_RE = /(^|[^*])\*([^*\n]+)\*(?!\*)/g;
const CITE_BADGE_RE = /\[([WS]\d+)\]/g;

/**
 * HTML 特殊字符全量转义（含单引号 &#39;）
 * @param {unknown} str
 * @returns {string}
 */
export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 外链 URL 严格白名单净化：
 * - 拒绝控制字符、协议相对路径 //、实体混淆以及非 http:/https: 协议
 * - 清空 URL 内嵌的 username / password 凭据防止钓鱼混淆
 * @param {unknown} rawUrl
 * @returns {string | null}
 */
export function sanitizeExternalUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  if (!rawUrl || CONTROL_CHAR_RE.test(rawUrl)) return null;

  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('//') || trimmed.startsWith('\\\\')) return null;
  if (ENTITY_OBFUSCATION_RE.test(trimmed)) return null;
  if (!/^https?:\/\//i.test(trimmed)) return null;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname) return null;
    parsed.username = '';
    parsed.password = '';
    const normalized = parsed.toString();
    if (CONTROL_CHAR_RE.test(normalized)) return null;
    return normalized;
  } catch {
    return null;
  }
}

/**
 * 从来源列表中提取合法引用编号集合（如 W1、S1）
 * @param {Array<unknown>} sources
 * @returns {Set<string>}
 */
function buildKnownCitationRefs(sources) {
  const refs = new Set();
  if (!Array.isArray(sources)) return refs;
  sources.forEach((item, idx) => {
    if (typeof item === 'string') {
      const tag = item.trim().toUpperCase();
      if (/^[WS]\d+$/.test(tag)) refs.add(tag);
      return;
    }
    if (!item || typeof item !== 'object') return;
    const rawRef = item.refId ?? item.ref ?? '';
    const cleaned = String(rawRef).trim().toUpperCase();
    if (/^[WS]\d+$/.test(cleaned)) {
      refs.add(cleaned);
      return;
    }
    if (item.type === 'satellite' || typeof item.coreExplanation === 'string') {
      refs.add(`S${idx + 1}`);
    } else if (item.title || item.url || item.key) {
      refs.add(`W${idx + 1}`);
    }
  });
  return refs;
}

/**
 * 仅针对尚未转换为 HTML 标签的原始文本切片执行正则替换，避免跨标签误匹配
 * @param {Array<{ raw: boolean, value: string }>} segments
 * @param {RegExp} regex
 * @param {(...args: any[]) => string} replacer
 * @returns {Array<{ raw: boolean, value: string }>}
 */
function mapRawSegments(segments, regex, replacer) {
  const next = [];
  for (const seg of segments) {
    if (!seg.raw || !seg.value) {
      next.push(seg);
      continue;
    }
    regex.lastIndex = 0;
    let lastIdx = 0;
    let match;
    while ((match = regex.exec(seg.value)) !== null) {
      if (match.index > lastIdx) {
        next.push({ raw: true, value: seg.value.slice(lastIdx, match.index) });
      }
      const replaced = replacer(...match);
      if (typeof replaced === 'string') {
        next.push({ raw: false, value: replaced });
      } else if (replaced && typeof replaced === 'object') {
        if (replaced.prefix) next.push({ raw: true, value: replaced.prefix });
        if (replaced.html) next.push({ raw: false, value: replaced.html });
      }
      lastIdx = regex.lastIndex;
      if (match[0].length === 0) regex.lastIndex += 1;
    }
    if (lastIdx < seg.value.length) {
      next.push({ raw: true, value: seg.value.slice(lastIdx) });
    }
  }
  return next;
}

function renderCitationsOnEscaped(escapedText, knownRefs) {
  if (!knownRefs || knownRefs.size === 0 || !escapedText.includes('[')) {
    return escapedText;
  }
  CITE_BADGE_RE.lastIndex = 0;
  return escapedText.replace(CITE_BADGE_RE, (full, ref) => {
    const key = String(ref).toUpperCase();
    if (!knownRefs.has(key)) return full;
    return `<button type="button" class="rc-cite-badge" data-ref="${key}">[${key}]</button>`;
  });
}

function renderItalicAndCitationsOnEscaped(escapedText, knownRefs) {
  let segs = [{ raw: true, value: escapedText }];
  segs = mapRawSegments(segs, ITALIC_RE, (_m, lead, inner) => ({
    prefix: lead,
    html: `<em>${renderCitationsOnEscaped(inner, knownRefs)}</em>`,
  }));
  return segs
    .map((s) => (s.raw ? renderCitationsOnEscaped(s.value, knownRefs) : s.value))
    .join('');
}

function renderEmphasisOnEscaped(escapedText, knownRefs) {
  let segs = [{ raw: true, value: escapedText }];
  segs = mapRawSegments(segs, BOLD_RE, (_m, inner) => `<strong>${renderItalicAndCitationsOnEscaped(inner, knownRefs)}</strong>`);
  segs = mapRawSegments(segs, ITALIC_RE, (_m, lead, inner) => ({
    prefix: lead,
    html: `<em>${renderCitationsOnEscaped(inner, knownRefs)}</em>`,
  }));
  return segs
    .map((s) => (s.raw ? renderCitationsOnEscaped(s.value, knownRefs) : s.value))
    .join('');
}

function renderSafeLinkMatch(_m, escapedLabel, escapedUrl) {
  // 仅还原 escapeHtml 对查询参数中 '&' 产生的 '&amp;'，绝不解码其他实体
  const candidateUrl = escapedUrl.replace(/&amp;/g, '&');
  if (candidateUrl === '/workbench') {
    const labelHtml = renderEmphasisOnEscaped(escapedLabel, null);
    return `<a class="rc-md-link" href="/workbench">${labelHtml}</a>`;
  }
  const safeUrl = sanitizeExternalUrl(candidateUrl);
  if (!safeUrl) {
    return `[${escapedLabel}]`;
  }
  const labelHtml = renderEmphasisOnEscaped(escapedLabel, null);
  return `<a class="rc-md-link" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">${labelHtml}</a>`;
}

function renderLinksAndItalicsOnEscaped(escapedText, knownRefs) {
  let segs = [{ raw: true, value: escapedText }];
  segs = mapRawSegments(segs, INLINE_LINK_RE, renderSafeLinkMatch);
  return segs
    .map((s) => (s.raw ? renderItalicAndCitationsOnEscaped(s.value, knownRefs) : s.value))
    .join('');
}

/**
 * 单行安全行内 Markdown 渲染：先全量 escapeHtml，再依次解析行内代码、加粗（支持内部嵌链接）、安全外链、斜体与引用角标
 * @param {string} rawLine
 * @param {Set<string>} knownRefs
 * @returns {string}
 */
function renderInline(rawLine, knownRefs) {
  const escaped = escapeHtml(rawLine);
  let segs = [{ raw: true, value: escaped }];

  // 1. 行内代码（内部保持纯转义文本，不再解析链接/强调/角标）
  segs = mapRawSegments(segs, INLINE_CODE_RE, (_m, code) => `<code class="rc-md-code">${code}</code>`);

  // 2. 加粗（允许包裹安全链接如 **[文本](url)**）
  segs = mapRawSegments(segs, BOLD_RE, (_m, inner) => `<strong>${renderLinksAndItalicsOnEscaped(inner, knownRefs)}</strong>`);

  // 3. 安全外链（仅在 sanitizeExternalUrl 通过或显式站内 /workbench 时渲染 <a>，否则退化为纯文本 [label]）
  segs = mapRawSegments(segs, INLINE_LINK_RE, renderSafeLinkMatch);

  // 4. 剩余文本段执行斜体与引用角标转换
  return segs
    .map((s) => (s.raw ? renderItalicAndCitationsOnEscaped(s.value, knownRefs) : s.value))
    .join('');
}

/**
 * 将 Markdown 原文拆分为「围栏代码块」与「常规文本段」（兼容流式未闭合的尾部代码块）
 * @param {string} text
 * @returns {Array<{ type: 'code', lang: string, content: string } | { type: 'text', content: string }>}
 */
function splitFencedBlocks(text) {
  const normalized = String(text ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  const blocks = [];

  let inCode = false;
  let codeLang = '';
  let codeLines = [];
  let textLines = [];

  const flushText = () => {
    if (textLines.length > 0) {
      blocks.push({ type: 'text', content: textLines.join('\n') });
      textLines = [];
    }
  };

  const flushCode = () => {
    blocks.push({ type: 'code', lang: codeLang, content: codeLines.join('\n') });
    codeLines = [];
    codeLang = '';
    inCode = false;
  };

  for (const line of lines) {
    if (!inCode) {
      const openMatch = FENCE_OPEN_RE.exec(line);
      if (openMatch) {
        flushText();
        inCode = true;
        codeLang = openMatch[1] || '';
        codeLines = [];
        continue;
      }
      textLines.push(line);
    } else {
      if (FENCE_CLOSE_RE.test(line)) {
        flushCode();
        continue;
      }
      codeLines.push(line);
    }
  }

  if (inCode) {
    flushCode();
  } else {
    flushText();
  }

  return blocks;
}

/**
 * 渲染非代码块的受限块级元素（标题、引用、分隔线、有序/无序列表、段落）
 * @param {string} text
 * @param {Set<string>} knownRefs
 * @returns {string}
 */
function renderTextBlockSegment(text, knownRefs) {
  const lines = text.split('\n');
  const htmlParts = [];

  let paraLines = [];
  let quoteLines = [];
  let listType = null; // 'ul' | 'ol' | null
  let listItems = [];

  const flushPara = () => {
    if (paraLines.length === 0) return;
    htmlParts.push(`<p>${paraLines.map((l) => renderInline(l, knownRefs)).join('<br>')}</p>`);
    paraLines = [];
  };

  const flushQuote = () => {
    if (quoteLines.length === 0) return;
    const inner = quoteLines
      .map((l) => (l.trim() ? renderInline(l, knownRefs) : ''))
      .join('<br>');
    htmlParts.push(`<blockquote class="rc-md-quote"><p>${inner}</p></blockquote>`);
    quoteLines = [];
  };

  const flushList = () => {
    if (!listType || listItems.length === 0) return;
    const cls = listType === 'ul' ? 'rc-md-ul' : 'rc-md-ol';
    const itemsHtml = listItems.map((item) => `<li>${renderInline(item, knownRefs)}</li>`).join('');
    htmlParts.push(`<${listType} class="${cls}">${itemsHtml}</${listType}>`);
    listType = null;
    listItems = [];
  };

  const flushAll = () => {
    flushPara();
    flushQuote();
    flushList();
  };

  for (const line of lines) {
    if (!line.trim()) {
      flushAll();
      continue;
    }

    // 分隔线需先于无序列表（--- / ***）判定
    if (HR_RE.test(line)) {
      flushAll();
      htmlParts.push('<hr class="rc-md-hr">');
      continue;
    }

    const headingMatch = HEADING_RE.exec(line);
    if (headingMatch) {
      flushAll();
      htmlParts.push(`<h4 class="rc-md-h">${renderInline(headingMatch[1], knownRefs)}</h4>`);
      continue;
    }

    const quoteMatch = BLOCKQUOTE_RE.exec(line);
    if (quoteMatch) {
      flushPara();
      flushList();
      quoteLines.push(quoteMatch[1]);
      continue;
    }

    const ulMatch = UL_ITEM_RE.exec(line);
    if (ulMatch) {
      flushPara();
      flushQuote();
      if (listType && listType !== 'ul') flushList();
      listType = 'ul';
      listItems.push(ulMatch[1]);
      continue;
    }

    const olMatch = OL_ITEM_RE.exec(line);
    if (olMatch) {
      flushPara();
      flushQuote();
      if (listType && listType !== 'ol') flushList();
      listType = 'ol';
      listItems.push(olMatch[1]);
      continue;
    }

    // 普通段落行
    flushQuote();
    flushList();
    paraLines.push(line);
  }

  flushAll();
  return htmlParts.join('\n');
}

/**
 * 将伴读回答的受限 Markdown 安全渲染为 HTML 字符串（零 DOM、零原始 HTML 执行风险）
 * @param {string} markdownText
 * @param {{ streaming?: boolean, sources?: Array<unknown> }} [options]
 * @returns {string}
 */
export function renderSafeMarkdown(markdownText, { streaming = false, sources = [] } = {}) {
  const raw = String(markdownText ?? '');
  if (!raw.trim()) return '';

  const knownRefs = buildKnownCitationRefs(sources);
  const blocks = splitFencedBlocks(raw);
  const rendered = [];

  for (const block of blocks) {
    if (block.type === 'code') {
      rendered.push(`<pre class="rc-code-block"><code>${escapeHtml(block.content)}</code></pre>`);
    } else {
      const segHtml = renderTextBlockSegment(block.content, knownRefs);
      if (segHtml) rendered.push(segHtml);
    }
  }

  // streaming 参数保留于签名以支持调用方透传（未闭合代码块已在 splitFencedBlocks 中兼容）
  void streaming;
  return rendered.join('\n');
}
