// 首頁（入口、常聊的角色、最近聊天）與角色目錄。
/* global $, el, chars, chats, card, settings, PROVIDERS, charById, chatsOf, startChat, openChat, saveChars,
   importCardFile, toast, viewCharId:writable */

function avatarEl(c, cls = 'av') {
  const a = el('div', cls);
  if (c && c.avatar) a.style.backgroundImage = `url("${c.avatar}")`;
  else a.textContent = c ? c.name.slice(0, 1) : '?';
  return a;
}

function timeLabel(t) {
  if (!t) return '';
  const d = new Date(t);
  const now = new Date();
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86400000);
  if (diff === 0) return d.toTimeString().slice(0, 5);
  if (diff === 1) return '昨天';
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function lastLine(ch) {
  const ms = ch.messages.filter((m) => m.role === 'user' || m.role === 'assistant');
  const m = ms[ms.length - 1];
  if (!m) return '（還沒有訊息）';
  const c = charById(ch.charId);
  const text = String(m.content || '').replace(/\{\{char\}\}/gi, c ? c.name : '').replace(/\{\{user\}\}/gi, '你').replace(/\s+/g, ' ');
  return (m.role === 'user' ? '你：' : '') + text;
}

let showAllChats = false;

function renderHome() {
  // 連線狀態
  const chip = $('homeStatus');
  const p = PROVIDERS[settings.source];
  const s = settings.status;
  const ok = s && s.source === settings.source;
  chip.className = 'chip' + (ok ? (s.ok ? ' ok' : ' bad') : '');
  chip.textContent = (ok ? (s.ok ? '● 已連線 · ' : '● 連線失敗 · ') : '未測試 · ') + p.name;

  const sorted = Object.values(chats).filter((c) => charById(c.charId)).sort((a, b) => b.updated - a.updated);

  // 常聊的角色：照最近聊天排，沒聊過的放後面
  const strip = $('charStrip');
  strip.textContent = '';
  const order = [];
  for (const ch of sorted) if (!order.includes(ch.charId)) order.push(ch.charId);
  for (const c of chars) if (!order.includes(c.id)) order.push(c.id);
  for (const id of order.slice(0, 12)) {
    const c = charById(id);
    const b = el('button', 'sc');
    b.type = 'button';
    b.appendChild(avatarEl(c));
    b.appendChild(el('span', '', c.name));
    b.onclick = () => startChat(id);
    strip.appendChild(b);
  }
  const add = el('button', 'sc');
  add.type = 'button';
  const plus = el('div', 'av add', '＋');
  add.appendChild(plus);
  add.appendChild(el('span', '', '新角色'));
  add.onclick = () => { location.hash = 'chars'; };
  strip.appendChild(add);

  // 最近聊天
  const list = $('recentList');
  list.textContent = '';
  const shown = showAllChats ? sorted : sorted.slice(0, 5);
  for (const ch of shown) {
    const c = charById(ch.charId);
    const row = el('button', 'rc');
    row.type = 'button';
    row.appendChild(avatarEl(c));
    const t = el('div', 't');
    t.appendChild(el('b', '', c.name));
    t.appendChild(el('p', '', lastLine(ch)));
    row.appendChild(t);
    row.appendChild(el('div', 'tm', timeLabel(ch.updated)));
    row.onclick = () => openChat(ch.id);
    list.appendChild(row);
  }
  if (!sorted.length) list.appendChild(el('div', 'empty-state', '還沒有聊天，點上面的角色開始聊吧。'));
  const tog = $('toggleAllChats');
  tog.hidden = sorted.length <= 5;
  tog.textContent = showAllChats ? '收起' : `全部 ${sorted.length} 段 ›`;
}
$('toggleAllChats').onclick = () => { showAllChats = !showAllChats; renderHome(); };

// ---------- 角色目錄 ----------
function renderChars() {
  const list = $('charList');
  list.textContent = '';
  for (const c of chars) {
    const row = el('div', 'rc');
    row.appendChild(avatarEl(c));
    const t = el('div', 't');
    t.appendChild(el('b', '', c.name));
    const n = chatsOf(c.id).length;
    t.appendChild(el('p', '', (n ? `${n} 段聊天 · ` : '') + (c.description ? c.description.replace(/\{\{char\}\}/gi, c.name).replace(/\{\{user\}\}/gi, '你').replace(/\s+/g, ' ') : '')));
    row.appendChild(t);
    const info = el('button', 'info', 'ⓘ');
    info.type = 'button';
    info.setAttribute('aria-label', `${c.name} 的資料`);
    info.onclick = (e) => { e.stopPropagation(); viewCharId = c.id; location.hash = 'card'; };
    row.appendChild(info);
    row.onclick = () => startChat(c.id);
    list.appendChild(row);
  }
}

$('importFile').onchange = async (e) => {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const c = await importCardFile(f);
    c.id = 'c' + Date.now().toString(36);
    c.imported = true;
    chars.push(c);
    saveChars();
    renderChars();
    toast(`已匯入「${c.name}」`);
  } catch (err) {
    toast('匯入失敗：' + (err.message || err));
  }
};

// 聊天畫面右上角 👤：看目前這個角色
$('chatCardBtn').onclick = () => { viewCharId = card.id; location.hash = 'card'; };
