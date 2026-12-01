// 伴读 SSE 流式通信引擎（零第三方依赖，可同时在浏览器与 node:test 环境中运行）：
// - 支持标准 SSE 多行 data: 拼接、CRLF 规范化、注释心跳帧忽略、UTF-8 跨分片安全解码
// - 自动兼容 application/json 非流式降级响应，保持上层事件监听逻辑完全一致

/**
 * 解析 SSE 文本缓冲区，按空行（\n\n）切分完整事件帧并返回未完整残留尾部
 * @param {string} buffer
 * @returns {{ events: Array<{ event: string, data: any }>, rest: string }}
 */
export function parseSseChunkBuffer(buffer) {
  const normalized = String(buffer ?? '').replace(/\r\n/g, '\n');
  const frames = normalized.split('\n\n');
  const rest = frames.pop() ?? '';
  const events = [];

  for (const frame of frames) {
    if (!frame || !frame.trim()) continue;
    const lines = frame.split('\n');
    let eventName = 'message';
    const dataLines = [];

    for (const rawLine of lines) {
      // 忽略空行与以冒号开头的 SSE 注释/心跳行
      if (!rawLine || rawLine.startsWith(':')) continue;

      const colonIdx = rawLine.indexOf(':');
      let field;
      let value;
      if (colonIdx === -1) {
        field = rawLine;
        value = '';
      } else {
        field = rawLine.slice(0, colonIdx);
        value = rawLine.slice(colonIdx + 1);
        // 按 WHATWG EventSource 规范剥离冒号后紧邻的单个空格
        if (value.startsWith(' ')) value = value.slice(1);
      }

      if (field === 'event') {
        const trimmed = value.trim();
        if (trimmed) eventName = trimmed;
      } else if (field === 'data') {
        dataLines.push(value);
      }
    }

    if (dataLines.length === 0) continue;

    const rawData = dataLines.join('\n');
    let parsedData = rawData;
    try {
      parsedData = JSON.parse(rawData);
    } catch {
      // 非 JSON 负载保留原始字符串
      parsedData = rawData;
    }

    events.push({ event: eventName, data: parsedData });
  }

  return { events, rest };
}

/**
 * 发起 POST JSON 请求并消费 SSE 流（同时兼容非流式 application/json 降级）
 * @param {string} url
 * @param {{
 *   body?: Record<string, any>,
 *   signal?: AbortSignal,
 *   onEvent?: (event: string, data: any) => void | Promise<void>,
 *   fetchImpl?: typeof fetch
 * }} [options]
 * @returns {Promise<any>}
 */
export async function streamSsePost(
  url,
  { body, signal, onEvent, fetchImpl = fetch } = {},
) {
  const emit = async (event, data) => {
    if (typeof onEvent === 'function') {
      await onEvent(event, data);
    }
  };

  let res;
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream, application/json',
      },
      body: JSON.stringify(body ?? {}),
      signal,
    });
  } catch (err) {
    if (signal?.aborted || err?.name === 'AbortError') {
      throw err;
    }
    const rawMsg = String(err?.message || '');
    if (/failed to fetch|networkerror|load failed|fetch failed/i.test(rawMsg)) {
      const wrapped = new Error('连接本地星图服务中断（可能服务刚刚重启或网络波动），请稍候几秒点击重试，或刷新页面后继续。');
      wrapped.code = 'NETWORK_ERROR';
      wrapped.cause = err;
      throw wrapped;
    }
    throw err;
  }

  if (!res.ok) {
    let parsedErr = null;
    try {
      const errText = await res.text();
      if (errText) {
        parsedErr = JSON.parse(errText);
      }
    } catch {
      parsedErr = null;
    }
    const message =
      parsedErr?.error ||
      parsedErr?.message ||
      `请求失败（HTTP ${res.status}）`;
    const err = new Error(message);
    err.status = res.status;
    err.code = parsedErr?.code || `HTTP_${res.status}`;
    if (parsedErr) err.payload = parsedErr;
    throw err;
  }

  const contentType = String(res.headers?.get?.('content-type') || '').toLowerCase();

  // 非流式 JSON 兼容分支：按顺序合成 meta -> sources -> delta -> done 事件流
  if (contentType.includes('application/json')) {
    const json = await res.json();
    const replyText = String(json?.reply ?? json?.text ?? '');
    const sourcesList = Array.isArray(json?.sources) ? json.sources : [];

    await emit('meta', {
      requestId: json?.requestId || null,
      mode: json?.mode || 'llm',
      model: json?.model || null,
      modelReady: json?.code !== 'MODEL_NOT_CONFIGURED',
      ...(json?.meta && typeof json.meta === 'object' ? json.meta : {}),
    });
    await emit('sources', {
      mode: sourcesList.length > 0 ? 'searched' : 'none',
      items: sourcesList,
    });
    if (replyText) {
      await emit('delta', { text: replyText });
    }
    await emit('done', json);
    return json;
  }

  // 无 ReadableStream 能力时的文本兜底
  if (!res.body || typeof res.body.getReader !== 'function') {
    const fullText = await res.text();
    const parsed = parseSseChunkBuffer(`${fullText}\n\n`);
    let doneData = null;
    for (const item of parsed.events) {
      if (item.event === 'done') doneData = item.data;
      await emit(item.event, item.data);
    }
    return doneData;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let doneData = null;

  const dispatchEvents = async (events) => {
    for (const item of events) {
      if (item.event === 'done') doneData = item.data;
      await emit(item.event, item.data);
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        buffer += decoder.decode(value, { stream: true });
        const { events, rest } = parseSseChunkBuffer(buffer);
        buffer = rest;
        if (events.length > 0) {
          await dispatchEvents(events);
        }
      }
    }

    // 刷新解码器可能残余的多字节 UTF-8 尾部
    const tailDecoded = decoder.decode();
    if (tailDecoded) {
      buffer += tailDecoded;
    }

    // 兜底处理未以 \n\n 结尾的最后一帧
    if (buffer.trim()) {
      const { events } = parseSseChunkBuffer(`${buffer}\n\n`);
      if (events.length > 0) {
        await dispatchEvents(events);
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }

  return doneData;
}
