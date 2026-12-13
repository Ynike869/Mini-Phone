// API 連線設定頁。
/* global $, el, settings, saveSettings, per, currentConn, secrets, renderHeader, PROVIDER_GROUPS, PROVIDERS, listModels, testConnection, card */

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
    const r = await testConnection(currentConn(), card);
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

