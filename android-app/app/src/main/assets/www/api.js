// 連線核心：HTTP、各來源的請求格式、模型清單、錯誤訊息。
/* global PROVIDERS */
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

// ---------- 提示詞 ----------
const USER_NAME = 'User';

function applyMacros(text, card) {
  return String(text || '')
    .replace(/\{\{char\}\}|<BOT>/gi, card.name)
    .replace(/\{\{user\}\}|<USER>/gi, USER_NAME);
}

function buildSystemPrompt(card) {
  const parts = [];
  parts.push(card.system_prompt ? applyMacros(card.system_prompt, card) : `你正在扮演 ${card.name}，和 ${USER_NAME} 聊天。`);
  if (card.description) parts.push(applyMacros(card.description, card));
  if (card.personality) parts.push(`${card.name} 的個性：` + applyMacros(card.personality, card));
  if (card.scenario) parts.push('情境：' + applyMacros(card.scenario, card));
  if (card.mes_example) parts.push('對話範例：\n' + applyMacros(card.mes_example, card).replace(/<START>\s*/gi, ''));
  parts.push('請用一兩句話簡短回覆。');
  return parts.join('\n\n');
}

/** 合併相鄰同角色、確保第一則是 user（Claude、Gemini 需要） */
function alternate(history) {
  const out = [];
  for (const m of history) {
    const role = m.role === 'user' ? 'user' : 'assistant';
    if (out.length && out[out.length - 1].role === role) out[out.length - 1].content += '\n\n' + m.content;
    else out.push({ role, content: m.content });
  }
  if (!out.length || out[0].role !== 'user') out.unshift({ role: 'user', content: '（開始對話）' });
  return out;
}

function buildTextPrompt(system, history, card) {
  const lines = history.map((m) => `${m.role === 'user' ? USER_NAME : card.name}: ${m.content}`);
  return `${system}\n\n${lines.join('\n')}\n${card.name}:`;
}

function cleanTextReply(text, card) {
  let t = String(text || '');
  for (const s of [`\n${USER_NAME}:`, `\n${card.name}:`]) {
    const i = t.indexOf(s);
    if (i >= 0) t = t.slice(0, i);
  }
  return t.trim();
}

// ---------- 送出 ----------
/**
 * conn: {source, url, key, model, maxTokens}
 * history: [{role:'user'|'assistant', content}]
 * 回傳 {text, tokens, model, finish}
 */
async function generate(conn, card, history, { onProgress, systemOverride } = {}) {
  const p = PROVIDERS[conn.source];
  if (!p) throw new Error('未知的來源：' + conn.source);
  const base = trimSlash(conn.url);
  if (!base) throw new Error('請先在設定填入端點網址');
  if (p.key === true && !conn.key) throw new Error('請先在設定填入 API 金鑰');
  const needsModel = !['kobold', 'horde', 'llamacpp'].includes(p.kind) && !(p.kind === 'tc' && p.id === 'koboldcpp');
  if (needsModel && !conn.model) throw new Error('請先在設定選擇模型');

  const system = systemOverride ?? buildSystemPrompt(card);
  const max = Math.max(1, Number(conn.maxTokens) || 30);
  const msgs = history.map((m) => ({ role: m.role === 'user' ? 'user' : 'assistant', content: m.content }));

  switch (p.kind) {
    case 'openai':
    case 'azure': {
      const body = { messages: [{ role: 'system', content: system }, ...msgs] };
      body[p.tokenParam || 'max_tokens'] = max;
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
      const j = await httpJson({ method: 'POST', url, headers, body: JSON.stringify(body) });
      const c = j.choices && j.choices[0];
      let text = c && c.message ? c.message.content : '';
      if (Array.isArray(text)) text = text.map((x) => x.text || '').join('');
      return { text: String(text || '').trim(), tokens: j.usage && j.usage.completion_tokens, model: j.model || conn.model, finish: c && c.finish_reason };
    }
    case 'claude': {
      const body = { model: conn.model, max_tokens: max, system, messages: alternate(msgs) };
      const j = await httpJson({
        method: 'POST', url: `${base}/messages`,
        headers: jsonHeaders({ 'x-api-key': conn.key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' }),
        body: JSON.stringify(body),
      });
      const text = (j.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
      return { text: text.trim(), tokens: j.usage && j.usage.output_tokens, model: j.model || conn.model, finish: j.stop_reason };
    }
    case 'gemini':
    case 'vertex': {
      const contents = alternate(msgs).map((m) => ({ role: m.role === 'user' ? 'user' : 'model', parts: [{ text: m.content }] }));
      const body = { systemInstruction: { parts: [{ text: system }] }, contents, generationConfig: { maxOutputTokens: max } };
      const model = encodeURIComponent(conn.model.replace(/^models\//, ''));
      let url, headers;
      if (p.kind === 'gemini') {
        url = `${trimV1(base).replace(/\/v1beta$/, '')}/v1beta/models/${model}:generateContent`;
        headers = jsonHeaders({ 'x-goog-api-key': conn.key });
      } else {
        url = `${base}/v1/publishers/google/models/${model}:generateContent?key=${encodeURIComponent(conn.key)}`;
        headers = jsonHeaders();
      }
      const j = await httpJson({ method: 'POST', url, headers, body: JSON.stringify(body) });
      if (j.promptFeedback && j.promptFeedback.blockReason) throw new Error('被安全過濾擋下：' + j.promptFeedback.blockReason);
      const cand = j.candidates && j.candidates[0];
      const text = cand && cand.content && cand.content.parts ? cand.content.parts.filter((x) => !x.thought).map((x) => x.text || '').join('') : '';
      return { text: text.trim(), tokens: j.usageMetadata && j.usageMetadata.candidatesTokenCount, model: j.modelVersion || conn.model, finish: cand && cand.finishReason };
    }
    case 'tc': {
      const prompt = buildTextPrompt(system, msgs, card);
      const body = { prompt, max_tokens: max, temperature: 0.7, stop: [`\n${USER_NAME}:`] };
      if (conn.model) body.model = conn.model;
      const url = `${trimV1(base)}${p.prefix || ''}/v1/completions`;
      const j = await httpJson({ method: 'POST', url, headers: jsonHeaders(bearer(conn.key)), body: JSON.stringify(body) });
      const c = j.choices && j.choices[0];
      return { text: cleanTextReply(c && c.text, card), tokens: j.usage && j.usage.completion_tokens, model: j.model || conn.model || p.name, finish: c && c.finish_reason };
    }
    case 'llamacpp': {
      const prompt = buildTextPrompt(system, msgs, card);
      const j = await httpJson({
        method: 'POST', url: `${trimV1(base)}/completion`, headers: jsonHeaders(bearer(conn.key)),
        body: JSON.stringify({ prompt, n_predict: max, stop: [`\n${USER_NAME}:`], cache_prompt: true }),
      });
      return { text: cleanTextReply(j.content, card), tokens: j.tokens_predicted, model: j.model || conn.model || 'llama.cpp', finish: j.stop_type };
    }
    case 'ollama': {
      const prompt = buildTextPrompt(system, msgs, card);
      const j = await httpJson({
        method: 'POST', url: `${trimV1(base)}/api/generate`, headers: jsonHeaders(),
        body: JSON.stringify({ model: conn.model, prompt, raw: true, stream: false, options: { num_predict: max, stop: [`\n${USER_NAME}:`] } }),
        timeoutMs: 300000,
      });
      return { text: cleanTextReply(j.response, card), tokens: j.eval_count, model: j.model || conn.model, finish: j.done_reason };
    }
    case 'kobold': {
      const prompt = buildTextPrompt(system, msgs, card);
      const j = await httpJson({
        method: 'POST', url: `${trimV1(base)}/api/v1/generate`, headers: jsonHeaders(),
        body: JSON.stringify({ prompt, max_length: max, stop_sequence: [`\n${USER_NAME}:`] }),
        timeoutMs: 300000,
      });
      return { text: cleanTextReply(j.results && j.results[0] && j.results[0].text, card), model: conn.model || 'KoboldAI' };
    }
    case 'novelai': {
      const prompt = buildTextPrompt(system, msgs, card);
      const j = await httpJson({
        method: 'POST', url: `${base}/ai/generate`, headers: jsonHeaders(bearer(conn.key)),
        body: JSON.stringify({ input: prompt, model: conn.model, parameters: { max_length: Math.min(max, 150), min_length: 1, temperature: 1, use_string: true } }),
      });
      return { text: cleanTextReply(j.output, card), model: conn.model };
    }
    case 'horde':
      return hordeGenerate(base, conn, buildTextPrompt(system, msgs, card), max, card, onProgress);
    default:
      throw new Error('還不支援的格式：' + p.kind);
  }
}

async function hordeGenerate(base, conn, prompt, max, card, onProgress) {
  const headers = jsonHeaders({ apikey: conn.key || '0000000000', 'Client-Agent': 'MiniPhone:0.1:github.com/Ynike869/Mini-Phone' });
  const body = { prompt, params: { n: 1, max_length: Math.max(16, max), max_context_length: 2048, stop_sequence: [`\n${USER_NAME}:`] } };
  if (conn.model) body.models = [conn.model];
  const start = await httpJson({ method: 'POST', url: `${base}/v2/generate/text/async`, headers, body: JSON.stringify(body) });
  if (!start.id) throw new Error('AI Horde 沒有接受請求：' + JSON.stringify(start).slice(0, 200));
  const deadline = Date.now() + 5 * 60 * 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 3000));
    const s = await httpJson({ url: `${base}/v2/generate/text/status/${start.id}`, headers });
    if (s.faulted) throw new Error('AI Horde 生成失敗');
    if (s.is_possible === false) throw new Error('AI Horde 目前沒有可用的工作者能跑這個請求');
    if (s.done && s.generations && s.generations[0]) {
      const g = s.generations[0];
      return { text: cleanTextReply(g.text, card), model: g.model || conn.model || 'AI Horde' };
    }
    if (onProgress) onProgress(`排隊中：第 ${s.queue_position ?? '?'} 位，約 ${s.wait_time ?? '?'} 秒`);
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
async function testConnection(conn, card, onProgress) {
  const result = { models: null, modelError: null, reply: null };
  try {
    result.models = await listModels(conn);
  } catch (e) {
    result.modelError = e.message;
  }
  const t0 = Date.now();
  const r = await generate(conn, card, [{ role: 'user', content: 'Hi' }], { onProgress, systemOverride: 'Reply with just "OK".' });
  result.reply = r;
  result.seconds = (Date.now() - t0) / 1000;
  return result;
}
