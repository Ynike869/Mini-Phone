// 連線核心：HTTP、各來源的請求格式、模型清單、錯誤訊息。
/* global PROVIDERS, USER_NAME, buildPrompt, messagesToText, splitSystem, splitThinkTags, estimateTokens, defaultPreset */
/* eslint-disable no-unused-vars */

// ---------- HTTP：App 裡走原生（不受跨網域限制），瀏覽器測試時走 fetch ----------
const _pending = {};
let _reqSeq = 0;
window.__nativeResp = (id, status, text, error) => {
  const p = _pending[id];
  if (!p) return;
  delete _pending[id];
  p({ status, text, error });
};

function hasNative() {
  return typeof window.NativeBridge !== 'undefined' && window.NativeBridge.isNative && window.NativeBridge.isNative();
}

async function http({ method = 'GET', url, headers = {}, body = null, timeoutMs = 120000 }) {
  if (hasNative()) {
    const id = 'r' + (++_reqSeq);
    const res = await new Promise((resolve) => {
      _pending[id] = resolve;
      window.NativeBridge.request(id, JSON.stringify({ method, url, headers, body, timeoutMs }));
    });
    if (res.error) throw new ApiError(0, res.error);
    return { status: res.status, text: res.text };
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { method, headers, body, signal: ctrl.signal });
    return { status: r.status, text: await r.text() };
  } catch (e) {
    throw new ApiError(0, e.name === 'AbortError' ? '等太久沒有回應（逾時）' : String(e.message || e));
  } finally {
    clearTimeout(timer);
  }
}

class ApiError extends Error {
  constructor(status, detail) {
    super(describeError(status, detail));
    this.status = status;
    this.detail = detail;
  }
}

function describeError(status, detail) {
  const d = detail ? String(detail).slice(0, 300) : '';
  let head;
  if (status === 0) head = '連不上伺服器，請檢查網址和網路';
  else if (status === 401) head = 'API 金鑰無效';
  else if (status === 403) head = '沒有權限（金鑰或帳號不能用這個模型）';
  else if (status === 404) head = '找不到（網址或模型名稱可能打錯）';
  else if (status === 400 || status === 422) head = '請求被拒絕（模型或參數不支援）';
  else if (status === 402) head = '額度不足';
  else if (status === 429) head = '太頻繁或額度用完，稍後再試';
  else if (status >= 500) head = '伺服器出錯，稍後再試';
  else head = '連線失敗';
  return (status ? `（${status}）` : '') + head + (d ? `\n${d}` : '');
}

function pickErrorText(text) {
  try {
    const j = JSON.parse(text);
    const e = j.error ?? j.detail ?? j.message ?? j.errors;
    if (typeof e === 'string') return e;
    if (e && typeof e.message === 'string') return e.message;
    if (Array.isArray(e) && e[0]) return e[0].message || JSON.stringify(e[0]);
    return JSON.stringify(j).slice(0, 300);
  } catch {
    return String(text || '').slice(0, 300);
  }
}

async function httpJson(opts) {
  const res = await http(opts);
  if (res.status < 200 || res.status >= 300) throw new ApiError(res.status, pickErrorText(res.text));
  try {
    return JSON.parse(res.text);
  } catch {
    throw new ApiError(res.status, '回傳的不是 JSON：' + String(res.text).slice(0, 200));
  }
}

const trimSlash = (u) => String(u || '').trim().replace(/\/+$/, '');
const trimV1 = (u) => trimSlash(u).replace(/\/v1$/, '');
const jsonHeaders = (extra = {}) => ({ 'Content-Type': 'application/json', ...extra });
const bearer = (key) => (key ? { Authorization: 'Bearer ' + key } : {});

// ---------- 串流 HTTP ----------
const _chunks = {};
window.__nativeChunk = (id, text) => { const f = _chunks[id]; if (f) f(text); };

/** 建立一個可以中途停止的控制器 */
function makeStopper() {
  const s = { stopped: false, hooks: [] };
  s.stop = () => { s.stopped = true; for (const h of s.hooks) { try { h(); } catch { /* ignore */ } } };
  s.onStop = (h) => { s.hooks.push(h); if (s.stopped) h(); };
  return s;
}

/** onText(chunk) 會被一直呼叫；回傳 {status, text}（錯誤時 text 是錯誤內容） */
async function httpStream({ method = 'POST', url, headers = {}, body = null, timeoutMs = 300000 }, onText, stopper) {
  if (hasNative()) {
    const id = 's' + (++_reqSeq);
    _chunks[id] = onText;
    if (stopper) stopper.onStop(() => window.NativeBridge.cancel(id));
    const res = await new Promise((resolve) => {
      _pending[id] = resolve;
      window.NativeBridge.requestStream(id, JSON.stringify({ method, url, headers, body, timeoutMs }));
    });
    delete _chunks[id];
    if (res.error === 'cancelled') return { status: res.status || 200, text: '', cancelled: true };
    if (res.error) throw new ApiError(0, res.error);
    return { status: res.status, text: res.text };
  }
  const ctrl = new AbortController();
  if (stopper) stopper.onStop(() => ctrl.abort());
  let r;
  try {
    r = await fetch(url, { method, headers, body, signal: ctrl.signal });
  } catch (e) {
    if (stopper && stopper.stopped) return { status: 0, text: '', cancelled: true };
    throw new ApiError(0, String(e.message || e));
  }
  if (r.status >= 400) return { status: r.status, text: await r.text() };
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      onText(dec.decode(value, { stream: true }));
    }
  } catch (e) {
    if (stopper && stopper.stopped) return { status: r.status, text: '', cancelled: true };
    throw new ApiError(0, String(e.message || e));
  }
  return { status: r.status, text: '' };
}

/** 把一段段文字切成完整的行，SSE 取 data: 後面的 JSON，NDJSON 直接整行 */
function lineParser(format, onJson) {
  let buf = '';
  return (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      let line = buf.slice(0, i).replace(/\r$/, '');
      buf = buf.slice(i + 1);
      if (format === 'sse') {
        if (!line.startsWith('data:')) continue;
        line = line.slice(5).trim();
        if (!line || line === '[DONE]') continue;
      } else if (!line.trim()) continue;
      try { onJson(JSON.parse(line)); } catch { /* 不完整或不是 JSON 的行略過 */ }
    }
  };
}

// ---------- 各來源支援哪些參數 ----------
const SAMPLER_KEYS = ['temperature', 'top_p', 'top_k', 'min_p', 'frequency_penalty', 'presence_penalty', 'repetition_penalty'];
const SAMPLER_NEUTRAL = { temperature: 1, top_p: 1, top_k: 0, min_p: 0, frequency_penalty: 0, presence_penalty: 0, repetition_penalty: 1 };

function supportedSamplers(source) {
  const p = PROVIDERS[source];
  switch (p.kind) {
    case 'openai': return p.id === 'openrouter' ? SAMPLER_KEYS : ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty'];
    case 'azure': return ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty'];
    case 'claude': case 'gemini': case 'vertex': return ['temperature', 'top_p', 'top_k'];
    case 'tc': case 'llamacpp': case 'ollama': return SAMPLER_KEYS;
    default: return ['temperature', 'top_p', 'top_k', 'min_p', 'repetition_penalty'];
  }
}
function supportsReasoning(source) {
  return ['openai', 'azure', 'claude', 'gemini', 'vertex'].includes(PROVIDERS[source].kind);
}
function supportsStream(source) {
  return ['openai', 'azure', 'claude', 'gemini', 'vertex', 'tc', 'llamacpp', 'ollama'].includes(PROVIDERS[source].kind);
}

/** 聊天補全只送「改過」的參數（避免有些模型不接受），文字補全全部照送 */
function samplerValues(preset, source, onlyChanged) {
  const out = {};
  for (const k of supportedSamplers(source)) {
    const v = Number(preset[k]);
    if (!isFinite(v)) continue;
    if (onlyChanged && v === SAMPLER_NEUTRAL[k]) continue;
    out[k] = v;
  }
  return out;
}

const CLAUDE_BUDGET = { min: 1024, low: 2048, medium: 4096, high: 8192, max: 16000 };
const GEMINI_BUDGET = { min: 0, low: 1024, medium: 8192, high: 16384, max: 24576 };
const OPENAI_EFFORT = { min: 'minimal', low: 'low', medium: 'medium', high: 'high', max: 'high' };

// ---------- 組請求 ----------
/**
 * 回傳 { url, headers, body, format:'sse'|'ndjson'|null, onEvent(json, st), parse(json, st) }
 * st = {text, reasoning, tokens, model, finish}
 */
function buildRequest(conn, preset, built, card, stream) {
  const p = PROVIDERS[conn.source];
  const base = trimSlash(conn.url);
  const max = Math.max(1, Math.round(preset.max_tokens) || 300);
  const effort = preset.reasoning_effort || 'auto';
  const stops = [`\n${USER_NAME}:`];

  switch (p.kind) {
    case 'openai':
    case 'azure': {
      const body = { messages: built.messages, ...samplerValues(preset, conn.source, true) };
      body[p.tokenParam || 'max_tokens'] = max;
      if (stream) body.stream = true;
      if (stream && p.id === 'openai') body.stream_options = { include_usage: true };
      if (p.id === 'openrouter') {
        if (preset.show_thoughts) body.include_reasoning = true;
        if (effort !== 'auto') body.reasoning = { effort: { min: 'low', max: 'high' }[effort] || effort };
      } else if (effort !== 'auto') {
        body.reasoning_effort = OPENAI_EFFORT[effort];
      }
      let url, headers;
      if (p.kind === 'azure') {
        url = `${base}/openai/deployments/${encodeURIComponent(conn.model)}/chat/completions?api-version=2024-10-21`;
        headers = jsonHeaders({ 'api-key': conn.key });
      } else {
        body.model = conn.model;
        url = `${base}/chat/completions`;
        headers = jsonHeaders(bearer(conn.key));
        if (p.id === 'openrouter') Object.assign(headers, { 'HTTP-Referer': 'https://github.com/Ynike869/Mini-Phone', 'X-Title': 'MiniPhone' });
      }
      return {
        url, headers, body, format: 'sse',
        onEvent(j, st) {
          const c = j.choices && j.choices[0];
          if (c && c.delta) {
            const d = c.delta;
            if (typeof d.content === 'string') st.text += d.content;
            const r = d.reasoning_content ?? d.reasoning;
            if (typeof r === 'string') st.reasoning += r;
          }
          if (c && c.finish_reason) st.finish = c.finish_reason;
          if (j.usage && j.usage.completion_tokens != null) st.tokens = j.usage.completion_tokens;
          if (j.model) st.model = j.model;
        },
        parse(j, st) {
          const c = j.choices && j.choices[0];
          let text = c && c.message ? c.message.content : '';
          if (Array.isArray(text)) text = text.map((x) => x.text || '').join('');
          st.text = String(text || '');
          const m = (c && c.message) || {};
          st.reasoning = String(m.reasoning_content ?? m.reasoning ?? '');
          st.tokens = j.usage && j.usage.completion_tokens;
          st.model = j.model || st.model;
          st.finish = c && c.finish_reason;
        },
      };
    }
    case 'claude': {
      const { system, messages } = splitSystem(built.messages);
      const body = { model: conn.model, max_tokens: max, messages, ...samplerValues(preset, conn.source, true) };
      if (system) body.system = system;
      if (effort !== 'auto') {
        const budget = CLAUDE_BUDGET[effort];
        body.thinking = { type: 'enabled', budget_tokens: budget };
        body.max_tokens = max + budget;
        delete body.temperature; delete body.top_k; delete body.top_p; // 思考模式不能改這些
      }
      if (stream) body.stream = true;
      return {
        url: `${base}/messages`,
        headers: jsonHeaders({ 'x-api-key': conn.key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' }),
        body, format: 'sse',
        onEvent(j, st) {
          if (j.type === 'message_start' && j.message) st.model = j.message.model || st.model;
          if (j.type === 'content_block_delta' && j.delta) {
            if (j.delta.type === 'text_delta') st.text += j.delta.text;
            if (j.delta.type === 'thinking_delta') st.reasoning += j.delta.thinking;
          }
          if (j.type === 'message_delta') {
            if (j.usage) st.tokens = j.usage.output_tokens;
            if (j.delta && j.delta.stop_reason) st.finish = j.delta.stop_reason;
          }
          if (j.type === 'error') st.error = (j.error && j.error.message) || 'Claude 回傳錯誤';
        },
        parse(j, st) {
          const blocks = j.content || [];
          st.text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('');
          st.reasoning = blocks.filter((b) => b.type === 'thinking').map((b) => b.thinking).join('\n');
          st.tokens = j.usage && j.usage.output_tokens;
          st.model = j.model || st.model;
          st.finish = j.stop_reason;
        },
      };
    }
    case 'gemini':
    case 'vertex': {
      const { system, messages } = splitSystem(built.messages);
      const contents = messages.map((m) => ({ role: m.role === 'user' ? 'user' : 'model', parts: [{ text: m.content }] }));
      const s = samplerValues(preset, conn.source, true);
      const generationConfig = { maxOutputTokens: max };
      if ('temperature' in s) generationConfig.temperature = s.temperature;
      if ('top_p' in s) generationConfig.topP = s.top_p;
      if ('top_k' in s) generationConfig.topK = s.top_k;
      const modelName = conn.model.replace(/^models\//, '');
      const thinks = /2\.5|[3-9]\.\d|thinking/i.test(modelName);
      if (thinks) {
        generationConfig.thinkingConfig = { includeThoughts: !!preset.show_thoughts };
        if (effort !== 'auto') generationConfig.thinkingConfig.thinkingBudget = effort === 'min' && /pro/i.test(modelName) ? 128 : GEMINI_BUDGET[effort];
      }
      const body = { contents, generationConfig };
      if (system) body.systemInstruction = { parts: [{ text: system }] };
      const model = encodeURIComponent(modelName);
      const action = stream ? 'streamGenerateContent' : 'generateContent';
      let url, headers;
      if (p.kind === 'gemini') {
        url = `${trimV1(base).replace(/\/v1beta$/, '')}/v1beta/models/${model}:${action}${stream ? '?alt=sse' : ''}`;
        headers = jsonHeaders({ 'x-goog-api-key': conn.key });
      } else {
        url = `${base}/v1/publishers/google/models/${model}:${action}?${stream ? 'alt=sse&' : ''}key=${encodeURIComponent(conn.key)}`;
        headers = jsonHeaders();
      }
      const take = (j, st, append) => {
        if (j.promptFeedback && j.promptFeedback.blockReason) st.error = '被安全過濾擋下：' + j.promptFeedback.blockReason;
        const cand = j.candidates && j.candidates[0];
        const parts = (cand && cand.content && cand.content.parts) || [];
        const text = parts.filter((x) => !x.thought).map((x) => x.text || '').join('');
        const thought = parts.filter((x) => x.thought).map((x) => x.text || '').join('');
        if (append) { st.text += text; st.reasoning += thought; } else { st.text = text; st.reasoning = thought; }
        if (cand && cand.finishReason) st.finish = cand.finishReason;
        if (j.usageMetadata && j.usageMetadata.candidatesTokenCount != null) st.tokens = j.usageMetadata.candidatesTokenCount;
        if (j.modelVersion) st.model = j.modelVersion;
      };
      return { url, headers, body, format: 'sse', onEvent: (j, st) => take(j, st, true), parse: (j, st) => take(j, st, false) };
    }
    case 'tc': {
      const body = { prompt: messagesToText(built.messages, card), max_tokens: max, stop: stops, ...samplerValues(preset, conn.source, false) };
      body.rep_pen = body.repetition_penalty;
      if (conn.model) body.model = conn.model;
      if (stream) body.stream = true;
      return {
        url: `${trimV1(base)}${p.prefix || ''}/v1/completions`,
        headers: jsonHeaders(bearer(conn.key)), body, format: 'sse',
        onEvent(j, st) {
          const c = j.choices && j.choices[0];
          if (c && typeof c.text === 'string') st.text += c.text;
          if (c && c.finish_reason) st.finish = c.finish_reason;
          if (j.usage && j.usage.completion_tokens != null) st.tokens = j.usage.completion_tokens;
          if (j.model) st.model = j.model;
        },
        parse(j, st) {
          const c = j.choices && j.choices[0];
          st.text = (c && c.text) || '';
          st.tokens = j.usage && j.usage.completion_tokens;
          st.model = j.model || st.model;
          st.finish = c && c.finish_reason;
        },
      };
    }
    case 'llamacpp': {
      const s = samplerValues(preset, conn.source, false);
      const body = { prompt: messagesToText(built.messages, card), n_predict: max, stop: stops, cache_prompt: true,
        temperature: s.temperature, top_p: s.top_p, top_k: s.top_k, min_p: s.min_p, repeat_penalty: s.repetition_penalty,
        frequency_penalty: s.frequency_penalty, presence_penalty: s.presence_penalty };
      if (stream) body.stream = true;
      return {
        url: `${trimV1(base)}/completion`, headers: jsonHeaders(bearer(conn.key)), body, format: 'sse',
        onEvent(j, st) {
          if (typeof j.content === 'string') st.text += j.content;
          if (j.tokens_predicted != null) st.tokens = j.tokens_predicted;
          if (j.stop_type) st.finish = j.stop_type;
        },
        parse(j, st) { st.text = j.content || ''; st.tokens = j.tokens_predicted; st.model = j.model || st.model; st.finish = j.stop_type; },
      };
    }
    case 'ollama': {
      const s = samplerValues(preset, conn.source, false);
      const options = { num_predict: max, num_ctx: preset.max_context, stop: stops, temperature: s.temperature, top_p: s.top_p, top_k: s.top_k,
        min_p: s.min_p, repeat_penalty: s.repetition_penalty, frequency_penalty: s.frequency_penalty, presence_penalty: s.presence_penalty };
      return {
        url: `${trimV1(base)}/api/generate`, headers: jsonHeaders(),
        body: { model: conn.model, prompt: messagesToText(built.messages, card), raw: true, stream: !!stream, options },
        format: 'ndjson',
        onEvent(j, st) {
          if (typeof j.response === 'string') st.text += j.response;
          if (typeof j.thinking === 'string') st.reasoning += j.thinking;
          if (j.eval_count != null) st.tokens = j.eval_count;
          if (j.done_reason) st.finish = j.done_reason;
          if (j.error) st.error = j.error;
        },
        parse(j, st) { st.text = j.response || ''; st.reasoning = j.thinking || ''; st.tokens = j.eval_count; st.model = j.model || st.model; st.finish = j.done_reason; },
      };
    }
    case 'kobold': {
      const s = samplerValues(preset, conn.source, false);
      return {
        url: `${trimV1(base)}/api/v1/generate`, headers: jsonHeaders(),
        body: { prompt: messagesToText(built.messages, card), max_length: max, max_context_length: preset.max_context, stop_sequence: stops,
          temperature: s.temperature, top_p: s.top_p, top_k: s.top_k, min_p: s.min_p, rep_pen: s.repetition_penalty },
        format: null,
        parse(j, st) { st.text = (j.results && j.results[0] && j.results[0].text) || ''; st.model = st.model || 'KoboldAI'; },
      };
    }
    case 'novelai': {
      const s = samplerValues(preset, conn.source, false);
      return {
        url: `${base}/ai/generate`, headers: jsonHeaders(bearer(conn.key)),
        body: { input: messagesToText(built.messages, card), model: conn.model,
          parameters: { max_length: Math.min(max, 150), min_length: 1, use_string: true, temperature: s.temperature, top_p: s.top_p,
            top_k: s.top_k, min_p: s.min_p, repetition_penalty: s.repetition_penalty } },
        format: null,
        parse(j, st) { st.text = j.output || ''; },
      };
    }
    default:
      throw new Error('還不支援的格式：' + p.kind);
  }
}

function cleanTextReply(text, card) {
  let t = String(text || '');
  for (const s of [`\n${USER_NAME}:`, `\n${card.name}:`]) {
    const i = t.indexOf(s);
    if (i >= 0) t = t.slice(0, i);
  }
  return t;
}

/** 把狀態整理成畫面要的樣子（拆出 <think>、文字補全切掉多寫的下一句） */
function viewOf(st, card, kind) {
  let text = st.text;
  let reasoning = st.reasoning;
  let thinking = false;
  if (!reasoning) {
    const s = splitThinkTags(text);
    if (s.reasoning || s.open) { reasoning = s.reasoning; text = s.text; thinking = s.open; }
  }
  if (['tc', 'llamacpp', 'ollama', 'kobold', 'novelai', 'horde'].includes(kind)) text = cleanTextReply(text, card);
  return { text: text.trim(), reasoning: reasoning.trim(), thinking, tokens: st.tokens, model: st.model, finish: st.finish };
}

// ---------- 送出 ----------
/**
 * 回傳 {text, reasoning, tokens, model, finish, stopped, used, maxContext, reasoningSeconds}
 * opts.onUpdate(view) 串流時一直被呼叫；opts.stopper 可中途停止
 */
async function generate(conn, preset, card, history, opts = {}) {
  const p = PROVIDERS[conn.source];
  if (!p) throw new Error('未知的來源：' + conn.source);
  const base = trimSlash(conn.url);
  if (!base) throw new Error('請先在設定填入端點網址');
  if (p.key === true && !conn.key) throw new Error('請先在設定填入 API 金鑰');
  const needsModel = !['kobold', 'horde', 'llamacpp'].includes(p.kind) && p.id !== 'koboldcpp';
  if (needsModel && !conn.model) throw new Error('請先在設定選擇模型');

  const built = buildPrompt(preset, card, history);
  const st = { text: '', reasoning: '', tokens: undefined, model: conn.model || p.name, finish: undefined };
  const t0 = Date.now();
  let firstReason = 0;
  let firstText = 0;
  const stopper = opts.stopper;
  const onUpdate = opts.onUpdate || (() => {});
  const finish = (stopped) => {
    const v = viewOf(st, card, p.kind);
    if (v.tokens == null && v.text) v.tokens = estimateTokens(v.text);
    const end = firstText || Date.now();
    return { ...v, stopped: !!stopped, used: built.used, maxContext: built.maxContext,
      keptHistory: built.keptHistory, totalHistory: built.totalHistory,
      reasoningSeconds: v.reasoning ? Math.max(0.1, ((end - (firstReason || t0)) / 1000)) : null, seconds: (Date.now() - t0) / 1000 };
  };

  if (p.kind === 'horde') {
    const r = await hordeGenerate(base, conn, preset, messagesToText(built.messages, card), stopper, onUpdate);
    Object.assign(st, r);
    return finish(stopper && stopper.stopped);
  }

  const stream = !!preset.stream && supportsStream(conn.source);
  const req = buildRequest(conn, preset, built, card, stream);
  const payload = { method: 'POST', url: req.url, headers: req.headers, body: JSON.stringify(req.body) };

  if (stream) {
    let last = 0;
    const tick = () => {
      if (st.reasoning && !firstReason) firstReason = Date.now();
      const v = viewOf(st, card, p.kind);
      if (v.text && !firstText) firstText = Date.now();
      const now = Date.now();
      if (now - last > 50) { last = now; onUpdate({ ...v, tokens: v.tokens ?? estimateTokens(v.text + v.reasoning), used: built.used, maxContext: built.maxContext }); }
    };
    const feed = lineParser(req.format, (j) => { req.onEvent(j, st); tick(); });
    const res = await httpStream(payload, feed, stopper);
    feed('\n');
    if (res.status >= 400) throw new ApiError(res.status, pickErrorText(res.text));
    if (st.error) throw new Error(st.error);
    return finish(res.cancelled);
  }

  // 不串流：等整段回來
  const pending = httpJson({ ...payload, timeoutMs: 300000 });
  let j;
  if (stopper) {
    const cancelled = new Promise((resolve) => stopper.onStop(() => resolve(null)));
    j = await Promise.race([pending, cancelled]);
    if (j === null) return finish(true);
  } else j = await pending;
  req.parse(j, st);
  if (st.error) throw new Error(st.error);
  if (st.reasoning) firstReason = t0;
  firstText = Date.now();
  const v = finish(false);
  onUpdate(v);
  return v;
}

async function hordeGenerate(base, conn, preset, prompt, stopper, onUpdate) {
  const headers = jsonHeaders({ apikey: conn.key || '0000000000', 'Client-Agent': 'MiniPhone:0.2:github.com/Ynike869/Mini-Phone' });
  const s = samplerValues(preset, conn.source, false);
  const body = { prompt, params: { n: 1, max_length: Math.max(16, Math.min(512, preset.max_tokens)), max_context_length: Math.min(preset.max_context, 8192),
    stop_sequence: [`\n${USER_NAME}:`], temperature: s.temperature, top_p: s.top_p, top_k: s.top_k, min_p: s.min_p, rep_pen: s.repetition_penalty } };
  if (conn.model) body.models = [conn.model];
  const start = await httpJson({ method: 'POST', url: `${base}/v2/generate/text/async`, headers, body: JSON.stringify(body) });
  if (!start.id) throw new Error('AI Horde 沒有接受請求：' + JSON.stringify(start).slice(0, 200));
  if (stopper) stopper.onStop(() => { http({ method: 'DELETE', url: `${base}/v2/generate/text/status/${start.id}`, headers }).catch(() => {}); });
  const deadline = Date.now() + 5 * 60 * 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 3000));
    if (stopper && stopper.stopped) return { text: '' };
    const st = await httpJson({ url: `${base}/v2/generate/text/status/${start.id}`, headers });
    if (st.faulted) throw new Error('AI Horde 生成失敗');
    if (st.is_possible === false) throw new Error('AI Horde 目前沒有可用的工作者能跑這個請求');
    if (st.done && st.generations && st.generations[0]) {
      const g = st.generations[0];
      return { text: g.text || '', model: g.model || conn.model || 'AI Horde' };
    }
    onUpdate({ text: '', reasoning: '', status: `排隊中：第 ${st.queue_position ?? '?'} 位，約 ${st.wait_time ?? '?'} 秒` });
  }
  throw new Error('AI Horde 等太久（超過 5 分鐘）');
}

// ---------- 模型清單 ----------
async function listModels(conn) {
  const p = PROVIDERS[conn.source];
  const base = trimSlash(conn.url);
  if (!base) throw new Error('請先填入端點網址');
  if (p.noModelList) return p.models || [];
  const ids = (arr, f = (x) => x.id) => (arr || []).map(f).filter(Boolean);
  switch (p.kind) {
    case 'openai': {
      const j = await httpJson({ url: `${base}/models`, headers: bearer(conn.key) });
      return ids(j.data || j.models || (Array.isArray(j) ? j : []), (x) => x.id || x.name);
    }
    case 'claude': {
      const j = await httpJson({ url: `${base}/models?limit=1000`, headers: { 'x-api-key': conn.key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' } });
      return ids(j.data);
    }
    case 'gemini': {
      const j = await httpJson({ url: `${trimV1(base).replace(/\/v1beta$/, '')}/v1beta/models?pageSize=1000`, headers: { 'x-goog-api-key': conn.key } });
      return (j.models || [])
        .filter((m) => !m.supportedGenerationMethods || m.supportedGenerationMethods.includes('generateContent'))
        .map((m) => m.name.replace(/^models\//, ''));
    }
    case 'tc': {
      if (p.id === 'huggingface') {
        const j = await httpJson({ url: `${trimV1(base)}/info`, headers: bearer(conn.key) });
        return j.model_id ? [j.model_id] : [];
      }
      const j = await httpJson({ url: `${trimV1(base)}${p.prefix || ''}${p.modelsPath || '/v1/models'}`, headers: bearer(conn.key) });
      return ids(j.data || (Array.isArray(j) ? j : []), (x) => x.id || x.name);
    }
    case 'llamacpp': {
      const j = await httpJson({ url: `${trimV1(base)}/v1/models`, headers: bearer(conn.key) });
      return ids(j.data);
    }
    case 'ollama': {
      const j = await httpJson({ url: `${trimV1(base)}/api/tags` });
      return ids(j.models, (x) => x.name);
    }
    case 'kobold': {
      const j = await httpJson({ url: `${trimV1(base)}/api/v1/model` });
      return j.result ? [j.result] : [];
    }
    case 'horde': {
      const j = await httpJson({ url: `${base}/v2/status/models?type=text`, headers: { 'Client-Agent': 'MiniPhone:0.1:github.com/Ynike869/Mini-Phone' } });
      return (Array.isArray(j) ? j : []).sort((a, b) => (b.count || 0) - (a.count || 0)).map((m) => m.name);
    }
    default:
      return p.models || [];
  }
}

/** 測試連線：先抓模型清單（能抓的話），再送一則極短訊息。 */

/** 測試連線：先抓模型清單（能抓的話），再送一則極短訊息（不串流、30 tokens）。 */
async function testConnection(conn, card) {
  const result = { models: null, modelError: null, reply: null };
  try {
    result.models = await listModels(conn);
  } catch (e) {
    result.modelError = e.message;
  }
  const preset = defaultPreset();
  preset.stream = false;
  preset.max_tokens = 30;
  preset.prompts = [{ identifier: 'main', name: 'Main Prompt', role: 'system', content: 'Reply with just "OK".' }, { identifier: 'chatHistory', marker: true }];
  preset.prompt_order = [{ identifier: 'main', enabled: true }, { identifier: 'chatHistory', enabled: true }];
  const r = await generate(conn, preset, card, [{ role: 'user', content: 'Hi' }]);
  result.reply = r;
  result.seconds = r.seconds;
  return result;
}
