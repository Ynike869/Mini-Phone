// 介面：聊天窗口、API 連線設定、角色卡。
/* global PROVIDER_GROUPS, PROVIDERS, DEFAULT_CARD, normalizeCard, importCardFile, generate, listModels, testConnection, hasNative */

const $ = (id) => document.getElementById(id);
const LS = {
  get(k, d) { try { const v = localStorage.getItem('mp.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { localStorage.setItem('mp.' + k, JSON.stringify(v)); },
};

// ---------- 狀態 ----------
const settings = Object.assign({ group: 'chat', source: 'custom', per: {}, maxTokens: 30, status: null }, LS.get('settings', {}));
let card = LS.get('card', null) || normalizeCard(DEFAULT_CARD);
let chat = LS.get('chat', null) || freshChat();
let busy = false;

function freshChat() {
  return { messages: card.first_mes ? [{ role: 'assistant', content: card.first_mes, greeting: true, at: Date.now() }] : [] };
}
function saveSettings() { LS.set('settings', settings); }
function saveChat() { LS.set('chat', chat); }

// 金鑰：App 裡用 Android Keystore 加密；瀏覽器測試時才退回 localStorage
const secrets = {
  get(src) { return hasNative() ? window.NativeBridge.getSecret('key.' + src) : (localStorage.getItem('mp.key.' + src) || ''); },
  set(src, v) { if (hasNative()) window.NativeBridge.setSecret('key.' + src, v); else localStorage.setItem('mp.key.' + src, v); },
};

function per(src = settings.source) {
  if (!settings.per[src]) settings.per[src] = { url: PROVIDERS[src].url, model: '' };
  return settings.per[src];
}
function currentConn() {
  const p = per();
  return { source: settings.source, url: p.url, model: p.model, key: secrets.get(settings.source), maxTokens: settings.maxTokens };
}

// ---------- 小工具 ----------
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2400);
}
function macro(text) {
  return String(text || '').replace(/\{\{char\}\}|<BOT>/gi, card.name).replace(/\{\{user\}\}|<USER>/gi, '你');
}
function paintAvatar(node) {
  if (card.avatar) { node.style.backgroundImage = `url("${card.avatar}")`; node.textContent = ''; }
  else { node.style.backgroundImage = ''; node.textContent = card.name.slice(0, 1); }
}

// ---------- 導覽 ----------
function show(name) {
  for (const s of ['chat', 'settings', 'card']) $(s).hidden = s !== name;
  if (name === 'settings') renderSettings();
  if (name === 'card') renderCard();
  if (name === 'chat') renderChat();
}
window.addEventListener('hashchange', () => show(location.hash.slice(1) || 'chat'));
document.addEventListener('click', (e) => {
  const go = e.target.closest('[data-go]');
  if (go) location.hash = go.dataset.go;
  if (e.target.closest('[data-back]')) history.length > 1 ? history.back() : (location.hash = 'chat');
});

// ---------- ① 聊天 ----------
function renderHeader() {
  paintAvatar($('chatAvatar'));
  $('chatName').textContent = card.name;
  const st = $('chatStatus');
  const p = PROVIDERS[settings.source];
  const s = settings.status;
  st.className = 'st' + (s && s.source === settings.source ? (s.ok ? ' ok' : ' bad') : '');
  st.querySelector('span').textContent = !s || s.source !== settings.source
    ? `未測試 · ${p.name}`
    : (s.ok ? `已連線 · ${p.name}` : `連線失敗 · ${p.name}`);
}

function renderChat() {
  renderHeader();
  const list = $('chatList');
  list.textContent = '';
  list.appendChild(el('div', 'day', '今天'));
  const msgs = chat.messages;
  const lastAi = msgs.map((m) => m.role).lastIndexOf('assistant');
  msgs.forEach((m, i) => {
    if (m.role === 'error') {
      const box = el('div', 'err', '⚠ ' + m.content);
      if (i === msgs.length - 1) {
        const retry = el('button', '', '〔重試〕');
        retry.onclick = () => runGenerate();
        box.appendChild(retry);
      }
      list.appendChild(box);
      return;
    }
    const row = el('div', 'm ' + (m.role === 'user' ? 'me' : 'ai'));
    if (m.role !== 'user') { const a = el('div', 'av'); paintAvatar(a); row.appendChild(a); }
    row.appendChild(el('div', 'bb', m.role === 'user' ? m.content : macro(m.content)));
    list.appendChild(row);
    if (m.role === 'assistant') {
      const meta = el('div', 'meta');
      if (m.greeting) meta.appendChild(el('span', '', '開場白（不消耗 API）'));
      else {
        const bits = [m.model, m.tokens != null ? `${m.tokens} tokens` : null, m.seconds != null ? `${m.seconds.toFixed(1)} 秒` : null].filter(Boolean);
        meta.appendChild(el('span', '', bits.join(' · ')));
      }
      if (i === lastAi && !m.greeting && i === msgs.length - 1) {
        const re = el('button', '', '↻ 重新生成');
        re.onclick = () => { if (busy) return; chat.messages.pop(); saveChat(); runGenerate(); };
        meta.appendChild(re);
      }
      list.appendChild(meta);
    }
  });
  if (busy) {
    const row = el('div', 'm ai typing');
    const a = el('div', 'av'); paintAvatar(a); row.appendChild(a);
    const bb = el('div', 'bb'); bb.id = 'typingText'; bb.appendChild(el('span', 'dots', '輸入中'));
    row.appendChild(bb);
    list.appendChild(row);
  }
  $('send').disabled = busy;
  list.scrollTop = list.scrollHeight;
}

async function runGenerate() {
  if (busy) return;
  // 移除上一則錯誤
  while (chat.messages.length && chat.messages[chat.messages.length - 1].role === 'error') chat.messages.pop();
  busy = true;
  renderChat();
  const conn = currentConn();
  const history = chat.messages.filter((m) => m.role === 'user' || m.role === 'assistant');
  const t0 = Date.now();
  try {
    const r = await generate(conn, card, history, {
      onProgress: (txt) => { const t = $('typingText'); if (t) t.textContent = txt; },
    });
    const seconds = (Date.now() - t0) / 1000;
    if (!r.text) {
      const why = /length|max_tokens|MAX_TOKENS/i.test(String(r.finish || ''))
        ? '回覆是空的：最大回覆長度太短（思考型模型會先把額度用在思考上），請到設定調高。'
        : '回覆是空的，模型沒有產生文字。';
      chat.messages.push({ role: 'error', content: why });
    } else {
      chat.messages.push({ role: 'assistant', content: r.text, model: r.model, tokens: r.tokens, seconds, at: Date.now() });
    }
    settings.status = { ok: true, source: settings.source, at: Date.now() };
  } catch (e) {
    chat.messages.push({ role: 'error', content: (e.message || String(e)) + '\n請到 ⚙ 設定檢查' });
    settings.status = { ok: false, source: settings.source, at: Date.now() };
  }
  busy = false;
  saveSettings();
  saveChat();
  renderChat();
}

function send() {
  const box = $('input');
  const text = box.value.trim();
  if (!text || busy) return;
  while (chat.messages.length && chat.messages[chat.messages.length - 1].role === 'error') chat.messages.pop();
  chat.messages.push({ role: 'user', content: text, at: Date.now() });
  box.value = '';
  autoGrow();
  saveChat();
  runGenerate();
}
function autoGrow() {
  const box = $('input');
  box.style.height = 'auto';
  box.style.height = Math.min(box.scrollHeight, 120) + 'px';
}
$('send').onclick = send;
$('input').addEventListener('input', autoGrow);
$('input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && window.matchMedia('(pointer:fine)').matches) { e.preventDefault(); send(); }
});

// ---------- ② API 連線設定 ----------
// 跟酒館一樣：先選 API 類型（聊天補全／文字補全／NovelAI／AI Horde／KoboldAI Classic），
// 聊天補全和文字補全再選來源。同一時間只會用目前選的這一個連線。
function apiTypeOptions() {
  const out = [];
  for (const g of PROVIDER_GROUPS) {
    if (g.id === 'other') for (const p of g.providers) out.push({ id: p.id, label: p.name });
    else out.push({ id: g.id, label: g.label });
  }
  return out;
}
function currentApiType() {
  const p = PROVIDERS[settings.source];
  return p.group === 'other' ? p.id : p.group;
}
function renderSettings() {
  const typeSel = $('apiType');
  typeSel.textContent = '';
  for (const t of apiTypeOptions()) { const o = el('option', '', t.label); o.value = t.id; typeSel.appendChild(o); }
  const type = currentApiType();
  typeSel.value = type;
  const g = PROVIDER_GROUPS.find((x) => x.id === type);
  $('sourceField').hidden = !g;
  const sel = $('source');
  sel.textContent = '';
  if (g) {
    for (const p of g.providers) { const o = el('option', '', p.name); o.value = p.id; sel.appendChild(o); }
    sel.value = settings.source;
  }
  fillSourceFields();
  $('maxTokens').value = settings.maxTokens;
}
$('apiType').onchange = (e) => {
  const id = e.target.value;
  const g = PROVIDER_GROUPS.find((x) => x.id === id);
  if (g) settings.source = settings.lastSource && settings.lastSource[id] ? settings.lastSource[id] : g.providers[0].id;
  else settings.source = id;
  saveSettings();
  renderSettings();
  renderHeader();
};

function fillSourceFields() {
  const p = PROVIDERS[settings.source];
  const cur = per();
  $('url').value = cur.url;
  $('url').placeholder = p.url || '例如 https://你的伺服器/v1';
  const local = /127\.0\.0\.1|localhost/.test(p.url);
  $('urlHint').textContent = local ? '跑在電腦上的後端：把 127.0.0.1 改成電腦在區網的 IP（例如 192.168.1.5），手機才連得到。' : '';
  $('keyField').hidden = p.key === false;
  $('keyLabel').textContent = p.key === true ? 'API 金鑰（加密存在手機裡）' : 'API 金鑰（可留空）';
  $('key').value = secrets.get(settings.source);
  $('key').placeholder = p.keyHint || '';
  showModel(cur.model);
  $('modelLabel').textContent = p.modelHint ? `模型（${p.modelHint}）` : '模型';
  $('fetchModels').hidden = !!p.noModelList;
  modelChoices = cur.models && cur.models.length ? cur.models : (p.models || []);
  $('modelHint').textContent = '';
  $('testResult').hidden = true;
}

// 模型選單：底部彈出、可滑動、可搜尋，也能直接輸入清單外的名稱
let modelChoices = [];
function setModelOptions(list) { modelChoices = list || []; }
function showModel(name) {
  const t = $('modelText');
  t.textContent = name || '點這裡選擇或輸入模型';
  t.className = name ? '' : 'empty';
}
function pickModel(name) {
  per().model = name;
  saveSettings();
  showModel(name);
  $('modelSheet').hidden = true;
}
function renderModelOptions() {
  const q = $('modelSearch').value.trim();
  const ql = q.toLowerCase();
  const list = $('modelOptions');
  list.textContent = '';
  const shown = modelChoices.filter((m) => !ql || m.toLowerCase().includes(ql));
  $('modelCount').textContent = modelChoices.length ? `共 ${modelChoices.length} 個` : '';
  if (q && !modelChoices.includes(q)) {
    const b = el('button', 'opt custom', `使用「${q}」`);
    b.onclick = () => pickModel(q);
    list.appendChild(b);
  }
  for (const m of shown) {
    const b = el('button', 'opt' + (m === per().model ? ' on' : ''), m);
    b.onclick = () => pickModel(m);
    list.appendChild(b);
  }
  if (!shown.length && !q) {
    list.appendChild(el('div', 'sheet-empty', PROVIDERS[settings.source].noModelList
      ? '這個來源沒有模型清單，請在上面直接輸入模型名稱。'
      : '還沒有清單。先關掉這裡按「取得清單」，或在上面直接輸入模型名稱。'));
  }
}
$('modelBtn').onclick = () => {
  $('modelSearch').value = '';
  $('modelSheet').hidden = false;
  renderModelOptions();
  const on = document.querySelector('.opt.on');
  if (on) on.scrollIntoView({ block: 'center' });
};
$('modelSearch').addEventListener('input', renderModelOptions);
$('modelSearch').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.value.trim()) pickModel(e.target.value.trim()); });
$('closeSheet').onclick = () => { $('modelSheet').hidden = true; };
$('modelSheet').addEventListener('click', (e) => { if (e.target.id === 'modelSheet') $('modelSheet').hidden = true; });

$('source').onchange = (e) => {
  settings.source = e.target.value;
  settings.lastSource = Object.assign({}, settings.lastSource, { [PROVIDERS[settings.source].group]: settings.source });
  saveSettings(); fillSourceFields(); renderHeader();
};
$('url').onchange = (e) => { per().url = e.target.value.trim(); saveSettings(); };
$('key').onchange = (e) => { secrets.set(settings.source, e.target.value.trim()); };
$('maxTokens').onchange = (e) => { settings.maxTokens = Math.max(1, Math.min(4096, parseInt(e.target.value, 10) || 30)); e.target.value = settings.maxTokens; saveSettings(); };
document.querySelectorAll('[data-step]').forEach((b) => {
  b.onclick = () => {
    settings.maxTokens = Math.max(10, Math.min(4096, settings.maxTokens + Number(b.dataset.step)));
    $('maxTokens').value = settings.maxTokens;
    saveSettings();
  };
});
$('toggleKey').onclick = () => { const k = $('key'); k.type = k.type === 'password' ? 'text' : 'password'; };

function commitFields() {
  per().url = $('url').value.trim();
  if (!$('keyField').hidden) secrets.set(settings.source, $('key').value.trim());
  saveSettings();
}

$('fetchModels').onclick = async () => {
  commitFields();
  const btn = $('fetchModels');
  btn.disabled = true;
  btn.textContent = '讀取中…';
  try {
    const models = await listModels(currentConn());
    per().models = models;
    saveSettings();
    setModelOptions(models);
    $('modelHint').textContent = models.length ? `取得 ${models.length} 個模型，點模型欄位就能選。` : '伺服器沒有回傳模型，請自己輸入模型名稱。';
    if (models.length && !per().model) pickModel(models[0]);
  } catch (e) {
    $('modelHint').textContent = '⚠ 抓不到模型清單：' + e.message;
  }
  btn.disabled = false;
  btn.textContent = '取得清單';
};

$('testBtn').onclick = async () => {
  commitFields();
  const btn = $('testBtn');
  const box = $('testResult');
  btn.disabled = true;
  box.hidden = false;
  box.className = 'result wait';
  box.textContent = '測試中…';
  try {
    const r = await testConnection(currentConn(), card, (txt) => { box.textContent = '測試中…' + txt; });
    const lines = [];
    if (r.models) {
      lines.push(`✓ 連線成功：取得 ${r.models.length} 個模型`);
      per().models = r.models;
      setModelOptions(r.models);
    } else {
      lines.push('✓ 連線成功' + (r.modelError ? '（模型清單抓不到，不影響聊天）' : ''));
    }
    const reply = r.reply.text ? `「${r.reply.text.slice(0, 40)}」` : '（空白，可能要調高最大回覆長度）';
    lines.push(`測試回覆 ${reply}，耗時 ${r.seconds.toFixed(1)} 秒`);
    lines.push(`模型：${r.reply.model || '—'}`);
    box.className = 'result ok';
    box.textContent = lines.join('\n');
    settings.status = { ok: true, source: settings.source, at: Date.now() };
  } catch (e) {
    box.className = 'result bad';
    box.textContent = '✗ ' + (e.message || String(e));
    settings.status = { ok: false, source: settings.source, at: Date.now() };
  }
  saveSettings();
  btn.disabled = false;
};

// ---------- ③ 角色卡 ----------
function renderCard() {
  paintAvatar($('cardAvatar'));
  $('cardName').textContent = card.name;
  const tags = $('cardTags');
  tags.textContent = '';
  const isDefault = card.name === DEFAULT_CARD.data.name && !card.imported;
  const tagList = [...(isDefault ? [] : ['已匯入']), ...card.tags, card.spec === 'chara_card_v3' ? '酒館 V3 格式' : card.spec === 'chara_card_v2' ? '酒館 V2 格式' : '酒館 V1 格式'];
  for (const t of tagList) tags.appendChild(el('em', '', t));
  const secs = $('cardSections');
  secs.textContent = '';
  const rows = [
    ['簡介', card.description], ['個性', card.personality], ['情境', card.scenario],
    ['開場白', card.first_mes], ['對話範例', card.mes_example.replace(/<START>\s*/gi, '')],
    ['系統提示', card.system_prompt], ['作者備註', card.creator_notes],
  ];
  for (const [label, text] of rows) {
    if (!text) continue;
    const s = el('div', 'sec');
    s.appendChild(el('b', '', label));
    s.appendChild(document.createTextNode(text));
    secs.appendChild(s);
  }
  $('resetCard').hidden = isDefault;
}

function useCard(c, msg) {
  card = c;
  LS.set('card', card);
  chat = freshChat();
  saveChat();
  renderCard();
  toast(msg);
}

$('importFile').onchange = async (e) => {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const c = await importCardFile(f);
    c.imported = true;
    useCard(c, `已匯入「${c.name}」，對話已重新開始`);
  } catch (err) {
    toast('匯入失敗：' + (err.message || err));
  }
};
$('resetCard').onclick = () => useCard(normalizeCard(DEFAULT_CARD), '已換回默認角色「小悠」');
$('restartChat').onclick = () => { chat = freshChat(); saveChat(); toast('對話已重新開始'); };

// ---------- 啟動 ----------
show(location.hash.slice(1) || 'chat');
