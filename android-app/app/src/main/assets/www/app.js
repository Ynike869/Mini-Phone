// 介面核心：狀態、導覽、聊天窗口。其他頁在 settings.js、presetpage.js、cardpage.js。
/* global PROVIDERS, DEFAULT_CARD, normalizeCard, generate, hasNative, makeStopper, buildPrompt,
   defaultPreset, BUILTIN_PRESET_NAME, renderSettings, renderCard, renderPresetPage, renderHome, renderChars */

const $ = (id) => document.getElementById(id);
const LS = {
  get(k, d) { try { const v = localStorage.getItem('mp.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { localStorage.setItem('mp.' + k, JSON.stringify(v)); },
};

// ---------- 狀態 ----------
const settings = Object.assign({ source: 'custom', per: {}, status: null }, LS.get('settings', {}));
// 角色：chars = [{id, name, ...}]；聊天：chats = {id: {id, charId, messages, updated}}
let chars = LS.get('chars', null);
let chats = LS.get('chats', null);
if (!chars) {
  // 從 0.2 以前的單一角色、單一聊天搬過來
  const def = { ...normalizeCard(DEFAULT_CARD), id: 'default' };
  chars = [def];
  chats = {};
  const oldCard = LS.get('card', null);
  const oldChat = LS.get('chat', null);
  let oldId = 'default';
  if (oldCard && oldCard.imported) { oldId = 'c' + Date.now().toString(36); chars.push({ ...oldCard, id: oldId }); }
  if (oldChat && oldChat.messages && oldChat.messages.length) {
    const last = oldChat.messages[oldChat.messages.length - 1];
    chats.ch1 = { id: 'ch1', charId: oldId, messages: oldChat.messages, updated: (last && last.at) || Date.now() };
    LS.set('currentChat', 'ch1');
  }
  LS.set('chars', chars);
  LS.set('chats', chats);
}
chats = chats || {};
let card = chars[0];
let chat = null;
let viewCharId = null; // 角色卡頁正在看的角色
{
  const cur = chats[LS.get('currentChat', '')];
  if (cur) { chat = cur; card = chars.find((c) => c.id === cur.charId) || chars[0]; }
}

const presets = LS.get('presets', null) || { [BUILTIN_PRESET_NAME]: defaultPreset() };
if (!presets[BUILTIN_PRESET_NAME]) presets[BUILTIN_PRESET_NAME] = defaultPreset();
let presetName = LS.get('presetName', BUILTIN_PRESET_NAME);
if (!presets[presetName]) presetName = BUILTIN_PRESET_NAME;
let busy = null; // 生成中時是 {stopper, view}

function saveSettings() { LS.set('settings', settings); }
function saveChars() { LS.set('chars', chars); }
function saveChat() {
  if (!chat) return;
  chat.updated = Date.now();
  chats[chat.id] = chat;
  LS.set('chats', chats);
}
function charById(id) { return chars.find((c) => c.id === id); }
function chatsOf(charId) { return Object.values(chats).filter((c) => c.charId === charId).sort((a, b) => b.updated - a.updated); }

/** 開一段新聊天（放開場白） */
function newChat(charId) {
  const c = charById(charId);
  const id = 'ch' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  chats[id] = { id, charId, updated: Date.now(),
    messages: c && c.first_mes ? [{ role: 'assistant', content: c.first_mes, greeting: true, at: Date.now() }] : [] };
  LS.set('chats', chats);
  return id;
}
function openChat(id) {
  if (!chats[id]) return;
  chat = chats[id];
  card = charById(chat.charId) || chars[0];
  LS.set('currentChat', id);
  if (location.hash === '#chat') show('chat'); else location.hash = 'chat';
}
/** 點角色：有聊過就回到最近那段，沒有就開新的 */
function startChat(charId) {
  const list = chatsOf(charId);
  openChat(list.length ? list[0].id : newChat(charId));
}
function savePresets() { LS.set('presets', presets); LS.set('presetName', presetName); }
function preset() { return presets[presetName]; }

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
  return { source: settings.source, url: p.url, model: p.model, key: secrets.get(settings.source) };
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
const fmt = (n) => Number(n).toLocaleString('en-US');

// ---------- 導覽 ----------
const SCREENS = ['home', 'chat', 'settings', 'card', 'preset', 'chars', 'worldbook'];
function show(name) {
  if (!SCREENS.includes(name)) name = 'home';
  if (name === 'chat' && !chat) name = 'home';
  for (const s of SCREENS) $(s).hidden = s !== name;
  if (name === 'settings') renderSettings();
  if (name === 'card') renderCard();
  if (name === 'preset') renderPresetPage();
  if (name === 'chat') renderChat();
  if (name === 'home') renderHome();
  if (name === 'chars') renderChars();
}
window.addEventListener('hashchange', () => show(location.hash.slice(1) || 'home'));
document.addEventListener('click', (e) => {
  const go = e.target.closest('[data-go]');
  if (go) location.hash = go.dataset.go;
  if (e.target.closest('[data-back]')) history.length > 1 ? history.back() : (location.hash = 'home');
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

/** 思考過程：跟酒館一樣折疊起來，點一下展開 */
function thinkBlock(reasoning, seconds, thinking) {
  const d = el('details', 'think');
  d.appendChild(el('summary', '', thinking ? '💭 思考中…' : `💭 已思考${seconds ? ` ${seconds.toFixed(1)} 秒` : ''}`));
  d.appendChild(el('div', 'think-body', reasoning || '（還沒有內容）'));
  return d;
}

function aiBubble(content, reasoning, reasoningSeconds, thinking) {
  const bb = el('div', 'bb');
  if (reasoning && preset().show_thoughts) bb.appendChild(thinkBlock(reasoning, reasoningSeconds, thinking));
  bb.appendChild(el('div', 'txt', content));
  return bb;
}

function renderChat() {
  renderHeader();
  const list = $('chatList');
  list.textContent = '';
  list.appendChild(el('div', 'day', '今天'));
  const msgs = chat.messages;
  msgs.forEach((m, i) => {
    if (m.role === 'error') {
      const box = el('div', 'err', '⚠ ' + m.content);
      if (i === msgs.length - 1 && !busy) {
        const retry = el('button', '', '〔重試〕');
        retry.onclick = () => runGenerate();
        box.appendChild(retry);
      }
      list.appendChild(box);
      return;
    }
    const row = el('div', 'm ' + (m.role === 'user' ? 'me' : 'ai'));
    if (m.role !== 'user') { const a = el('div', 'av'); paintAvatar(a); row.appendChild(a); }
    row.appendChild(m.role === 'user' ? el('div', 'bb', m.content) : aiBubble(macro(m.content), m.reasoning, m.reasoningSeconds, false));
    list.appendChild(row);
    if (m.role === 'assistant') {
      const meta = el('div', 'meta');
      if (m.greeting) meta.appendChild(el('span', '', '開場白'));
      else {
        const bits = [m.model, m.tokens != null ? `${m.tokens} tokens` : null, m.seconds != null ? `${m.seconds.toFixed(1)} 秒` : null, m.stopped ? '已停止' : null].filter(Boolean);
        meta.appendChild(el('span', '', bits.join(' · ')));
      }
      if (!m.greeting && i === msgs.length - 1 && !busy) {
        const re = el('button', '', '↻ 重新生成');
        re.onclick = () => { if (busy) return; chat.messages.pop(); saveChat(); runGenerate(); };
        meta.appendChild(re);
      }
      list.appendChild(meta);
    }
  });
  if (busy) {
    const row = el('div', 'm ai');
    row.id = 'liveRow';
    const a = el('div', 'av'); paintAvatar(a); row.appendChild(a);
    row.appendChild(el('div', 'bb'));
    list.appendChild(row);
    const meta = el('div', 'meta');
    meta.id = 'liveMeta';
    list.appendChild(meta);
    updateLive(busy.view);
  }
  const sendBtn = $('send');
  sendBtn.classList.toggle('stop', !!busy);
  sendBtn.textContent = busy ? '■' : '➤';
  sendBtn.setAttribute('aria-label', busy ? '停止' : '送出');
  updateContextInfo();
  list.scrollTop = list.scrollHeight;
}

/** 串流中只更新最後那一則，不重畫整個畫面 */
function updateLive(v) {
  const row = $('liveRow');
  if (!row) return;
  const list = $('chatList');
  const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
  const old = row.querySelector('.bb');
  const oldDetails = old.querySelector('details');
  const wasOpen = !!(oldDetails && oldDetails.open);
  let bb;
  if (!v || (!v.text && !v.reasoning)) {
    bb = el('div', 'bb typing');
    bb.appendChild(el('span', 'dots', v && v.status ? v.status : '輸入中'));
  } else {
    bb = aiBubble(macro(v.text), v.reasoning, null, !v.text);
    bb.querySelector('.txt').appendChild(el('span', 'cursor'));
    const d = bb.querySelector('details');
    if (d && wasOpen) d.open = true;
  }
  row.replaceChild(bb, old);
  const meta = $('liveMeta');
  if (meta) meta.textContent = v && v.tokens ? `生成中…　已收到約 ${v.tokens} tokens` : '生成中…';
  if (nearBottom) list.scrollTop = list.scrollHeight;
}

function updateContextInfo() {
  const info = $('ctxInfo');
  try {
    const history = chat.messages.filter((m) => m.role === 'user' || m.role === 'assistant');
    const b = buildPrompt(preset(), card, history);
    let t = `上下文 ${fmt(b.used)} / ${fmt(b.maxContext)} tokens`;
    if (b.keptHistory < b.totalHistory) t += `（較舊的 ${b.totalHistory - b.keptHistory} 則沒有送出）`;
    info.textContent = t;
  } catch {
    info.textContent = '';
  }
}

async function runGenerate() {
  if (busy) return;
  while (chat.messages.length && chat.messages[chat.messages.length - 1].role === 'error') chat.messages.pop();
  busy = { stopper: makeStopper(), view: null };
  renderChat();
  const conn = currentConn();
  const history = chat.messages.filter((m) => m.role === 'user' || m.role === 'assistant');
  try {
    const r = await generate(conn, preset(), card, history, {
      stopper: busy.stopper,
      onUpdate: (v) => { busy.view = v; updateLive(v); },
    });
    if (!r.text && !r.reasoning) {
      if (!r.stopped) {
        const why = /length|max_tokens|MAX_TOKENS/i.test(String(r.finish || ''))
          ? '回覆是空的：最大回覆長度太短（思考型模型會先把額度用在思考上），請到 🎛 預設調高。'
          : '回覆是空的，模型沒有產生文字。';
        chat.messages.push({ role: 'error', content: why });
      }
    } else {
      chat.messages.push({ role: 'assistant', content: r.text, reasoning: r.reasoning || undefined, reasoningSeconds: r.reasoningSeconds,
        model: r.model, tokens: r.tokens, seconds: r.seconds, stopped: r.stopped || undefined, at: Date.now() });
    }
    settings.status = { ok: true, source: settings.source, at: Date.now() };
  } catch (e) {
    chat.messages.push({ role: 'error', content: (e.message || String(e)) + '\n請到 ⚙ 設定檢查' });
    settings.status = { ok: false, source: settings.source, at: Date.now() };
  }
  busy = null;
  saveSettings();
  saveChat();
  renderChat();
}

function send() {
  if (busy) { busy.stopper.stop(); return; }
  const box = $('input');
  const text = box.value.trim();
  if (!text) return;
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
