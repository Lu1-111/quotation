// 大模型客户端配置与健壮 JSON / 流式多轮对话工具（供全站 Agent 与阅读伴读共用）
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { generateText, streamText } from 'ai';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

const THINKING_TOGGLE_HOST_RE = /deepseek|bigmodel\.cn|api\.z\.ai|\bglm-|dashscope|qwen|volces|ark\.cn|moonshot|kimi/i;

export function unwrapLlmError(error) {
  if (!error) return error;
  if (error?.name === 'AI_RetryError' && error?.lastError) {
    return error.lastError;
  }
  return error;
}

export function supportsThinkingToggle({ baseURL = '', modelName = '' } = {}) {
  return THINKING_TOGGLE_HOST_RE.test(`${baseURL} ${modelName}`);
}

export function isUnsupportedParamError(error) {
  const err = unwrapLlmError(error);
  const status = Number(err?.statusCode ?? err?.status ?? 0);
  const msg = String(err?.message || '') + ' ' + String(err?.responseBody || '');
  if (/thinking|reasoning_effort|response_format|unknown field|extra_forbidden|unrecognized|invalid.*param|unsupported/i.test(msg)) {
    return true;
  }
  return status === 400 && /param|field|body|property|option/i.test(msg);
}

export function isUnsupportedToolsError(error) {
  const err = unwrapLlmError(error);
  const status = Number(err?.statusCode ?? err?.status ?? 0);
  const msg = String(err?.message || '') + ' ' + String(err?.responseBody || '');
  if (/tool|function_call|function calling|tools.*not.*support|does not support tools/i.test(msg)) {
    return status === 400 || status === 422 || /not.*support|unsupported|invalid|unknown/i.test(msg);
  }
  return false;
}

export function normalizeBaseURL(raw) {
  let url = String(raw || '').trim();
  if (!url) return '';
  url = url.replace(/\/+$/, '');
  url = url.replace(/\/chat\/completions$/i, '');
  url = url.replace(/\/+$/, '');
  return url;
}

export function formatSafeLlmErrorMessage(error) {
  const err = unwrapLlmError(error);
  if (!err) return '模型服务调用异常，请稍后重试。';
  if (err?.name === 'AbortError') return '本轮传输已中止。';
  if (err?.name === 'TimeoutError' || /timeout|timed out/i.test(String(err?.message || ''))) {
    return '模型响应超时，请稍后重试或检查网络连接。';
  }
  const rawMsg = String(err?.message || '');
  if (/fetch failed|failed to fetch|ECONNREFUSED|ENOTFOUND|ECONNRESET|ETIMEDOUT|UND_ERR_/i.test(rawMsg)) {
    return '无法连接到数据工作台配置的大模型 API，请前往「数据工作台 → API 与模型统一设置」核对 Base URL、API Key 及网络连通性。';
  }
  const status = Number(err?.statusCode ?? err?.status ?? 0);
  if (status === 401 || status === 403) {
    return '大模型 API Key 无效或无权限，请前往数据工作台核对配置。';
  }
  if (status === 429) {
    return '大模型接口触发频率限制，请稍后再试。';
  }
  if (status >= 500) {
    return `上游大模型服务暂时繁忙（HTTP ${status}），请稍后重试。`;
  }
  const clean = rawMsg
    .replace(/Bearer\s+[A-Za-z0-9._\-+/=]+/gi, 'Bearer [已隐藏]')
    .replace(/sk-[A-Za-z0-9_\-]{8,}/g, '[已隐藏]')
    .slice(0, 180);
  return clean || '模型服务调用异常，请稍后重试。';
}

function buildCombinedAbortSignal(signal, timeoutMs) {
  if (signal && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    return AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
  }
  if (signal) return signal;
  if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
    return AbortSignal.timeout(timeoutMs);
  }
  return undefined;
}

function buildProviderOptions({
  useReasoning = false,
  reasoningEffort = null,
  thinkingBudgetTokens = null,
  useJsonFormat = false,
  sendDisableThinking = false,
} = {}) {
  const opts = {};
  if (useReasoning && reasoningEffort && reasoningEffort !== 'none') {
    opts.reasoning_effort = reasoningEffort;
    opts.thinking = {
      type: 'enabled',
      ...(Number.isFinite(thinkingBudgetTokens) ? { budget_tokens: thinkingBudgetTokens } : {}),
    };
  } else if (sendDisableThinking) {
    opts.thinking = { type: 'disabled' };
  }
  if (useJsonFormat) {
    opts.response_format = { type: 'json_object' };
  }
  return Object.keys(opts).length > 0 ? { starAtlasLlm: opts } : undefined;
}

function normalizeUsage(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const inputTokens =
    typeof usage.inputTokens === 'number'
      ? usage.inputTokens
      : typeof usage.inputTokens?.total === 'number'
        ? usage.inputTokens.total
        : typeof usage.promptTokens === 'number'
          ? usage.promptTokens
          : null;
  const outputTokens =
    typeof usage.outputTokens === 'number'
      ? usage.outputTokens
      : typeof usage.outputTokens?.total === 'number'
        ? usage.outputTokens.total
        : typeof usage.completionTokens === 'number'
          ? usage.completionTokens
          : null;
  const totalTokens =
    typeof usage.totalTokens === 'number'
      ? usage.totalTokens
      : inputTokens != null && outputTokens != null
        ? inputTokens + outputTokens
        : null;
  if (inputTokens == null && outputTokens == null && totalTokens == null) return null;
  return { inputTokens, outputTokens, totalTokens };
}

export function extractJsonObject(text) {
  const raw = String(text ?? '').trim();
  const stripped = raw
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const tryParse = (candidate) => {
    try {
      return JSON.parse(candidate);
    } catch {
      // 尝试修复常见尾随逗号或未转义控制字符
      const repaired = candidate.replace(/,\s*([}\]])/g, '$1');
      try {
        return JSON.parse(repaired);
      } catch {
        return null;
      }
    }
  };

  const direct = tryParse(stripped);
  if (direct && typeof direct === 'object') return direct;

  // 提取最外层大括号包裹的 JSON 对象
  const start = stripped.indexOf('{');
  const end = stripped.lastIndexOf('}');
  if (start >= 0 && end > start) {
    const sliced = tryParse(stripped.slice(start, end + 1));
    if (sliced && typeof sliced === 'object') return sliced;
  }

  throw new Error('模型输出中未能解析出合法的 JSON 对象。');
}

export function createModelClient({ baseURL, modelName, apiKey }) {
  const cleanBaseURL = normalizeBaseURL(baseURL);
  const cleanModelName = String(modelName || '').trim();
  if (!cleanBaseURL || !cleanModelName) return null;
  const provider = createOpenAICompatible({
    name: 'star-atlas-llm',
    baseURL: cleanBaseURL,
    apiKey: apiKey || 'not-needed',
  });
  const model = provider.chatModel(cleanModelName);
  try {
    Object.defineProperty(model, '__starAtlasProviderConfig', {
      value: {
        baseURL: cleanBaseURL,
        modelName: cleanModelName,
        apiKeyConfigured: Boolean(apiKey),
      },
      enumerable: false,
      configurable: true,
    });
  } catch {
    // ignore if frozen
  }
  return model;
}

export async function generateStructuredJson({
  model,
  instructions,
  prompt,
  temperature = 0.2,
  timeoutMs = 90_000,
  signal,
  maxRetries = 1,
  reasoningEffort = null,
  thinkingBudgetTokens = null,
  responseFormatJson = false,
  providerConfig = null,
}) {
  if (!model) {
    throw new Error('未配置可用的大模型（AGENT_BASE_URL / AGENT_MODEL）。');
  }

  const effectiveProviderConfig = providerConfig || model?.__starAtlasProviderConfig || null;
  let lastError = null;
  let tryWithReasoning = Boolean(reasoningEffort && reasoningEffort !== 'none');
  let tryWithJsonFormat = Boolean(responseFormatJson);
  let tryDisableThinking = !tryWithReasoning && (!effectiveProviderConfig || supportsThinkingToggle(effectiveProviderConfig));

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      const providerOptions = buildProviderOptions({
        useReasoning: tryWithReasoning,
        reasoningEffort,
        thinkingBudgetTokens,
        useJsonFormat: tryWithJsonFormat,
        sendDisableThinking: tryDisableThinking,
      });
      const result = await generateText({
        model,
        system: instructions,
        prompt,
        temperature,
        ...(providerOptions ? { providerOptions } : {}),
        abortSignal: buildCombinedAbortSignal(signal, timeoutMs),
      });
      return extractJsonObject(result.text);
    } catch (error) {
      lastError = error;
      const unwrapped = unwrapLlmError(error);
      const msg = String(unwrapped?.message || error?.message || '');
      // 如果因上游网关/模型不支持扩展参数导致 HTTP 400，则自动兼容降级扩展字段并保持同一轮尝试
      if ((tryWithReasoning || tryWithJsonFormat || tryDisableThinking) && isUnsupportedParamError(error)) {
        if (tryWithJsonFormat && /response_format/i.test(msg)) {
          tryWithJsonFormat = false;
        } else if (tryWithReasoning) {
          tryWithReasoning = false;
          tryDisableThinking = false;
        } else if (tryDisableThinking) {
          tryDisableThinking = false;
        } else {
          tryWithJsonFormat = false;
        }
        attempt -= 1;
        continue;
      }
      if (unwrapped?.name === 'AbortError' || unwrapped?.name === 'TimeoutError' || error?.name === 'AbortError' || error?.name === 'TimeoutError') {
        throw error;
      }
      if (attempt < maxRetries) {
        prompt = `${prompt}\n\n【格式纠正】上一次输出未能解析为 JSON，请严格只输出一个合法 JSON 对象，不要包含 Markdown 代码块或任何额外解释。`;
      }
    }
  }
  throw lastError;
}

export async function generateChatText({
  model,
  instructions,
  messages = null,
  prompt = null,
  temperature = 0.4,
  maxOutputTokens = 1600,
  timeoutMs = 60_000,
  signal = null,
  reasoningEffort = null,
  thinkingBudgetTokens = null,
  tools = null,
  stopWhen = null,
  providerConfig = null,
}) {
  if (!model) {
    throw Object.assign(new Error('未配置可用的大模型（AGENT_BASE_URL / AGENT_MODEL）。'), {
      code: 'MODEL_NOT_CONFIGURED',
    });
  }

  const effectiveProviderConfig = providerConfig || model?.__starAtlasProviderConfig || null;
  let tryWithReasoning = Boolean(reasoningEffort && reasoningEffort !== 'none');
  let tryDisableThinking = !tryWithReasoning && Boolean(effectiveProviderConfig && supportsThinkingToggle(effectiveProviderConfig));
  let omittedThinking = false;

  for (let retry = 0; retry <= 1; retry += 1) {
    try {
      const providerOptions = buildProviderOptions({
        useReasoning: tryWithReasoning,
        reasoningEffort,
        thinkingBudgetTokens,
        sendDisableThinking: tryDisableThinking,
      });
      const result = await generateText({
        model,
        system: instructions,
        ...(Array.isArray(messages) && messages.length ? { messages } : { prompt: String(prompt || '') }),
        temperature,
        maxOutputTokens,
        ...(providerOptions ? { providerOptions } : {}),
        ...(tools ? { tools } : {}),
        ...(stopWhen ? { stopWhen } : {}),
        abortSignal: buildCombinedAbortSignal(signal, timeoutMs),
      });

      const toolCalls = Array.isArray(result.steps)
        ? result.steps.flatMap((step) =>
            (step.toolCalls || []).map((tc, idx) => ({
              toolCallId: tc.toolCallId || `tc-${idx}`,
              toolName: tc.toolName,
              input: tc.input ?? tc.args ?? null,
              output: (step.toolResults || []).find((tr) => tr.toolCallId === tc.toolCallId)?.output ?? null,
            })),
          )
        : [];

      return {
        text: String(result.text || ''),
        reasoning: String(result.reasoningText || ''),
        toolCalls,
        usage: normalizeUsage(result.totalUsage || result.usage),
        finishReason: String(result.finishReason || 'stop'),
        downgraded: { omittedThinking, omittedTools: false },
      };
    } catch (error) {
      const unwrapped = unwrapLlmError(error);
      if (retry === 0 && (tryWithReasoning || tryDisableThinking) && isUnsupportedParamError(error) && !isUnsupportedToolsError(error)) {
        tryWithReasoning = false;
        tryDisableThinking = false;
        omittedThinking = true;
        continue;
      }
      if (tools && isUnsupportedToolsError(error)) {
        throw Object.assign(unwrapped || error, { code: 'TOOLS_UNSUPPORTED' });
      }
      throw error;
    }
  }
  throw new Error('模型调用失败。');
}

export async function streamChatText({
  model,
  instructions,
  messages = null,
  prompt = null,
  temperature = 0.45,
  maxOutputTokens = 1600,
  timeoutMs = 90_000,
  signal = null,
  reasoningEffort = null,
  thinkingBudgetTokens = null,
  tools = null,
  stopWhen = null,
  providerConfig = null,
  onDelta = null,
  onReasoningDelta = null,
  onToolCall = null,
  onToolResult = null,
  onToolError = null,
}) {
  if (!model) {
    throw Object.assign(new Error('未配置可用的大模型（AGENT_BASE_URL / AGENT_MODEL）。'), {
      code: 'MODEL_NOT_CONFIGURED',
    });
  }

  const effectiveProviderConfig = providerConfig || model?.__starAtlasProviderConfig || null;
  let tryWithReasoning = Boolean(reasoningEffort && reasoningEffort !== 'none');
  let tryDisableThinking = !tryWithReasoning && Boolean(effectiveProviderConfig && supportsThinkingToggle(effectiveProviderConfig));
  let omittedThinking = false;

  for (let retry = 0; retry <= 1; retry += 1) {
    let emittedText = false;
    let fullText = '';
    let fullReasoning = '';
    let finishReason = 'stop';
    let finalUsage = null;
    let streamError = null;
    const toolCalls = [];
    const toolCallMap = new Map();

    try {
      const providerOptions = buildProviderOptions({
        useReasoning: tryWithReasoning,
        reasoningEffort,
        thinkingBudgetTokens,
        sendDisableThinking: tryDisableThinking,
      });

      const result = streamText({
        model,
        system: instructions,
        ...(Array.isArray(messages) && messages.length ? { messages } : { prompt: String(prompt || '') }),
        temperature,
        maxOutputTokens,
        ...(providerOptions ? { providerOptions } : {}),
        ...(tools ? { tools } : {}),
        ...(stopWhen ? { stopWhen } : {}),
        abortSignal: buildCombinedAbortSignal(signal, timeoutMs),
        onError: ({ error }) => {
          if (!streamError) streamError = error;
        },
      });

      const iterable = result.stream || result.fullStream;
      if (iterable) {
        for await (const part of iterable) {
          if (!part || typeof part !== 'object') continue;
          if (part.type === 'text-delta') {
            const delta = typeof part.text === 'string' ? part.text : typeof part.textDelta === 'string' ? part.textDelta : '';
            if (delta) {
              emittedText = true;
              fullText += delta;
              if (onDelta) await onDelta({ text: delta });
            }
          } else if (part.type === 'reasoning-delta') {
            const delta = typeof part.text === 'string' ? part.text : typeof part.textDelta === 'string' ? part.textDelta : '';
            if (delta) {
              fullReasoning += delta;
              if (onReasoningDelta) await onReasoningDelta({ text: delta });
            }
          } else if (part.type === 'tool-call') {
            const entry = {
              toolCallId: part.toolCallId || `tc-${toolCalls.length + 1}`,
              toolName: part.toolName,
              input: part.input ?? part.args ?? null,
              output: null,
            };
            toolCalls.push(entry);
            toolCallMap.set(entry.toolCallId, entry);
            if (onToolCall) await onToolCall(entry);
          } else if (part.type === 'tool-result') {
            const existing = toolCallMap.get(part.toolCallId);
            const output = part.output ?? part.result ?? null;
            if (existing) existing.output = output;
            if (onToolResult) {
              await onToolResult({
                toolCallId: part.toolCallId,
                toolName: part.toolName,
                input: existing?.input ?? part.input ?? null,
                output,
              });
            }
          } else if (part.type === 'tool-error') {
            if (onToolError) {
              await onToolError({
                toolCallId: part.toolCallId,
                toolName: part.toolName,
                error: part.error,
              });
            }
          } else if (part.type === 'finish') {
            finishReason =
              typeof part.finishReason === 'string'
                ? part.finishReason
                : part.finishReason?.unified || 'stop';
            finalUsage = normalizeUsage(part.totalUsage || part.usage);
          } else if (part.type === 'error') {
            streamError = part.error || new Error('上游流式输出中断');
            break;
          }
        }
      } else if (result.textStream) {
        for await (const delta of result.textStream) {
          if (!delta) continue;
          emittedText = true;
          fullText += delta;
          if (onDelta) await onDelta({ text: delta });
        }
      }

      if (streamError) {
        throw streamError;
      }

      if (!finalUsage) {
        try {
          finalUsage = normalizeUsage((await result.totalUsage) || (await result.usage));
        } catch {
          // ignore
        }
      }

      return {
        text: fullText,
        reasoning: fullReasoning,
        toolCalls,
        usage: finalUsage,
        finishReason,
        downgraded: { omittedThinking, omittedTools: false },
      };
    } catch (error) {
      const unwrapped = unwrapLlmError(error);
      if (!emittedText && retry === 0 && (tryWithReasoning || tryDisableThinking) && isUnsupportedParamError(error) && !isUnsupportedToolsError(error)) {
        tryWithReasoning = false;
        tryDisableThinking = false;
        omittedThinking = true;
        continue;
      }
      if (!emittedText && tools && isUnsupportedToolsError(error)) {
        throw Object.assign(unwrapped || error, { code: 'TOOLS_UNSUPPORTED' });
      }
      throw error;
    }
  }
  throw new Error('流式模型调用失败。');
}

async function atomicWriteJson(filePath, data) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  await rename(tmp, filePath);
}

export function createLlmConfigStore(secretsDir) {
  const settingsPath = path.join(secretsDir, 'settings.json');
  const secretsPath = path.join(secretsDir, 'secrets.json');
  const managed = process.env.STAR_ATLAS_MANAGED_MODEL === '1';
  let cachedZhihuAccessSecret = null;

  async function readJsonSafe(filePath) {
    try {
      return JSON.parse(await readFile(filePath, 'utf8'));
    } catch {
      return {};
    }
  }

  async function getConfig() {
    const savedSettings = await readJsonSafe(settingsPath);
    const savedSecrets = await readJsonSafe(secretsPath);

    const provider = managed
      ? {
          baseURL: process.env.AGENT_BASE_URL || 'https://api.deepseek.com/v1',
          modelName: process.env.AGENT_MODEL || 'deepseek-flash',
          apiKey: process.env.AGENT_API_KEY,
        }
      : {
          baseURL: savedSettings.baseURL || process.env.AGENT_BASE_URL,
          modelName: savedSettings.modelName || process.env.AGENT_MODEL,
          apiKey: savedSecrets.apiKey || process.env.AGENT_API_KEY,
        };
    const baseURL = normalizeBaseURL(provider.baseURL || '');
    const modelName = String(provider.modelName || '').trim();
    const apiKey = String(provider.apiKey || '').trim();
    const zhihuAccessSecret = String(savedSecrets.zhihuAccessSecret || process.env.ZHIHU_ACCESS_SECRET || '').trim();
    cachedZhihuAccessSecret = zhihuAccessSecret;

    return {
      baseURL,
      modelName,
      apiKey,
      zhihuAccessSecret,
      ready: Boolean(baseURL && modelName && (!managed || apiKey)),
    };
  }

  async function initialize() {
    await getConfig();
  }

  function getZhihuAccessSecretSync() {
    if (typeof cachedZhihuAccessSecret === 'string' && cachedZhihuAccessSecret.length > 0) {
      return cachedZhihuAccessSecret;
    }
    return String(process.env.ZHIHU_ACCESS_SECRET || '').trim();
  }

  async function getPublicConfig() {
    const cfg = await getConfig();
    return {
      baseURL: cfg.baseURL,
      modelName: cfg.modelName,
      apiKeyConfigured: Boolean(cfg.apiKey),
      zhihuAccessSecretConfigured: Boolean(cfg.zhihuAccessSecret),
      ready: cfg.ready,
      managed,
    };
  }

  async function saveConfig({ baseURL, modelName, apiKey, zhihuAccessSecret } = {}) {
    const currentSettings = await readJsonSafe(settingsPath);
    const currentSecrets = await readJsonSafe(secretsPath);

    const nextSettings = {
      ...currentSettings,
      ...(typeof baseURL === 'string' ? { baseURL: normalizeBaseURL(baseURL) } : {}),
      ...(typeof modelName === 'string' ? { modelName: modelName.trim() } : {}),
    };
    await atomicWriteJson(settingsPath, nextSettings);

    const nextSecrets = { ...currentSecrets };
    let secretsDirty = false;
    if (typeof apiKey === 'string' && apiKey.trim()) {
      nextSecrets.apiKey = apiKey.trim();
      secretsDirty = true;
    }
    if (typeof zhihuAccessSecret === 'string' && zhihuAccessSecret.trim()) {
      nextSecrets.zhihuAccessSecret = zhihuAccessSecret.trim();
      secretsDirty = true;
    }
    if (secretsDirty) {
      await atomicWriteJson(secretsPath, nextSecrets);
    }
    return getPublicConfig();
  }

  async function getModel() {
    const cfg = await getConfig();
    if (!cfg.ready) return { model: null, modelName: null, config: cfg };
    return {
      model: createModelClient(cfg),
      modelName: cfg.modelName,
      config: cfg,
    };
  }

  return {
    managed,
    initialize,
    getConfig,
    getPublicConfig,
    getZhihuAccessSecretSync,
    saveConfig,
    getModel,
  };
}
