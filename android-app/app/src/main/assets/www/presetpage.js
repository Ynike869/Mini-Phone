// 預設頁：選預設、匯入／匯出、參數、提示詞條目。
/* global $, el, toast, presets, presetName:writable, preset, savePresets, settings, hasNative,
   defaultPreset, importPreset, exportPreset, promptLabel, HIDDEN_PROMPTS, REASONING_EFFORTS, BUILTIN_PRESET_NAME,
   supportedSamplers, supportsReasoning, supportsStream, PROVIDERS */

let presetTab = 'params';

function renderPresetPage() {
  const sel = $('presetSelect');
  sel.textContent = '';
  for (const name of Object.keys(presets)) {
    const o = el('option', '', name);
    o.value = name;
    sel.appendChild(o);
  }
  sel.value = presetName;
  $('presetReset').textContent = presetName === BUILTIN_PRESET_NAME ? '還原' : '刪除';
  for (const b of $('presetTabs').querySelectorAll('button')) b.classList.toggle('on', b.dataset.tab === presetTab);
  $('tabParams').hidden = presetTab !== 'params';
  $('tabPrompts').hidden = presetTab !== 'prompts';
  if (presetTab === 'params') renderParams(); else renderPrompts();
}

$('presetTabs').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  presetTab = b.dataset.tab;
  renderPresetPage();
});
$('presetSelect').onchange = (e) => { presetName = e.target.value; savePresets(); renderPresetPage(); };

// ---------- 參數 ----------
const PARAM_SPECS = [
  { key: 'temperature', label: '溫度', min: 0, max: 2, step: 0.01 },
  { key: 'top_p', label: 'Top P', min: 0, max: 1, step: 0.01 },
  { key: 'top_k', label: 'Top K', min: 0, max: 200, step: 1 },
  { key: 'frequency_penalty', label: '頻率懲罰', min: -2, max: 2, step: 0.01 },
  { key: 'presence_penalty', label: '存在懲罰', min: -2, max: 2, step: 0.01 },
  { key: 'repetition_penalty', label: '重複懲罰', min: 1, max: 2, step: 0.01 },
  { key: 'min_p', label: 'Min P', min: 0, max: 1, step: 0.01 },
];

function toggleRow(label, on, onChange, dim) {
  const it = el('div', 'it' + (dim ? ' dim' : ''));
  const r = el('div', 'row1');
  r.appendChild(el('span', 'n', label));
  const t = el('button', 'tg' + (on ? ' on' : ''));
  t.type = 'button';
  t.setAttribute('role', 'switch');
  t.setAttribute('aria-checked', String(!!on));
  t.setAttribute('aria-label', label);
  t.onclick = () => { const v = !t.classList.contains('on'); t.classList.toggle('on', v); t.setAttribute('aria-checked', String(v)); onChange(v); };
  r.appendChild(t);
  it.appendChild(r);
  return it;
}

function sliderRow(label, value, { min, max, step }, onChange, dim) {
  const it = el('div', 'it' + (dim ? ' dim' : ''));
  const r = el('div', 'row1');
  r.appendChild(el('span', 'n', label));
  const n = el('input');
  n.type = 'number'; n.min = min; n.max = max; n.step = step; n.value = value;
  n.setAttribute('aria-label', label);
  r.appendChild(n);
  it.appendChild(r);
  const s = el('input');
  s.type = 'range'; s.min = min; s.max = max; s.step = step; s.value = value;
  s.setAttribute('aria-label', label);
  it.appendChild(s);
  const decimals = step < 1 ? 2 : 0;
  const set = (v, from) => {
    let x = Number(v);
    if (!isFinite(x)) return;
    x = Math.min(max, Math.max(min, x));
    x = Number(x.toFixed(decimals));
    if (from !== n) n.value = x;
    if (from !== s) s.value = x;
    onChange(x);
  };
  s.oninput = () => set(s.value, s);
  n.onchange = () => set(n.value, null);
  return it;
}

function renderParams() {
  const p = preset();
  const box = $('tabParams');
  box.textContent = '';
  const save = () => savePresets();
  const src = settings.source;
  const prov = PROVIDERS[src];

  box.appendChild(el('div', 'sect', '回覆'));
  const reply = el('div', 'box');
  const streamRow = toggleRow('流式輸出（邊生成邊顯示）', p.stream, (v) => { p.stream = v; save(); }, !supportsStream(src));
  reply.appendChild(streamRow);
  reply.appendChild(sliderRow('最大回覆長度', p.max_tokens, { min: 16, max: 16384, step: 1 }, (v) => { p.max_tokens = v; save(); }));
  const ctxMax = p.max_context_unlocked ? 2000000 : 131072;
  reply.appendChild(sliderRow('最大上下文', Math.min(p.max_context, ctxMax), { min: 512, max: ctxMax, step: 1 }, (v) => { p.max_context = v; save(); }));
  reply.appendChild(toggleRow('解鎖上下文上限', p.max_context_unlocked, (v) => { p.max_context_unlocked = v; save(); renderParams(); }));
  box.appendChild(reply);
  if (!supportsStream(src)) box.appendChild(el('div', 'hint', `${prov.name} 不支援流式輸出，會等整段生成完才顯示。`));

  box.appendChild(el('div', 'sect', '思考'));
  const think = el('div', 'box');
  const canThink = supportsReasoning(src);
  const it = el('div', 'it' + (canThink ? '' : ' dim'));
  const r = el('div', 'row1');
  r.appendChild(el('span', 'n', '思考強度'));
  const sel = el('select');
  sel.setAttribute('aria-label', '思考強度');
  for (const e of REASONING_EFFORTS) { const o = el('option', '', e.label); o.value = e.id; sel.appendChild(o); }
  sel.value = p.reasoning_effort;
  sel.onchange = () => { p.reasoning_effort = sel.value; save(); };
  r.appendChild(sel);
  it.appendChild(r);
  think.appendChild(it);
  think.appendChild(toggleRow('顯示思考過程（折疊，可點開）', p.show_thoughts, (v) => { p.show_thoughts = v; save(); }));
  box.appendChild(think);
  box.appendChild(el('div', 'hint', canThink
    ? '「自動」就是不指定，交給模型自己決定。Claude、Gemini 會換算成思考用的 token 額度；OpenAI 相容的服務會送 reasoning_effort。'
    : `${prov.name} 沒有思考強度設定；如果模型回 <think> 標籤，一樣會折疊起來顯示。`));

  const sup = new Set(supportedSamplers(src));
  const sect = el('div', 'sect', '取樣參數');
  sect.appendChild(el('small', '', '灰色＝目前的 API 不支援'));
  box.appendChild(sect);
  const sm = el('div', 'box');
  for (const spec of PARAM_SPECS) {
    sm.appendChild(sliderRow(spec.label, p[spec.key], spec, (v) => { p[spec.key] = v; save(); }, !sup.has(spec.key)));
  }
  box.appendChild(sm);
}

// ---------- 提示詞條目 ----------
function renderPrompts() {
  const p = preset();
  const list = $('promptList');
  list.textContent = '';
  const byId = Object.fromEntries(p.prompts.map((x) => [x.identifier, x]));
  for (const o of p.prompt_order) {
    if (HIDDEN_PROMPTS.has(o.identifier)) continue;
    const pr = byId[o.identifier];
    if (!pr) continue;
    const row = el('div', 'pm' + (o.enabled ? '' : ' off'));
    row.dataset.id = o.identifier;
    const h = el('span', 'h', '≡');
    h.setAttribute('aria-label', '拖曳排序');
    row.appendChild(h);
    const t = el('button', 'tg' + (o.enabled ? ' on' : ''));
    t.type = 'button';
    t.setAttribute('role', 'switch');
    t.setAttribute('aria-checked', String(o.enabled));
    t.setAttribute('aria-label', promptLabel(pr));
    t.onclick = () => { o.enabled = !o.enabled; savePresets(); renderPrompts(); };
    row.appendChild(t);
    row.appendChild(el('span', 'n', promptLabel(pr)));
    if (pr.marker) row.appendChild(el('span', 'k', '自動帶入'));
    else {
      const e = el('button', 'e', '✎');
      e.type = 'button';
      e.setAttribute('aria-label', '編輯 ' + promptLabel(pr));
      e.onclick = () => openPromptSheet(pr.identifier);
      row.appendChild(e);
    }
    h.addEventListener('pointerdown', (ev) => startDrag(ev, row));
    list.appendChild(row);
  }
}

/** 按住 ≡ 上下拖曳 */
function startDrag(ev, row) {
  ev.preventDefault();
  const list = $('promptList');
  row.classList.add('dragging');
  // 監聽整個頁面（拖曳時列會在 DOM 裡移動，綁在把手上會斷掉）
  const handle = document;
  const move = (e) => {
    e.preventDefault();
    const rows = [...list.querySelectorAll('.pm')].filter((r) => r !== row);
    let before = null;
    for (const r of rows) {
      const b = r.getBoundingClientRect();
      if (e.clientY < b.top + b.height / 2) { before = r; break; }
    }
    if (before) list.insertBefore(row, before); else list.appendChild(row);
  };
  const up = () => {
    handle.removeEventListener('pointermove', move);
    handle.removeEventListener('pointerup', up);
    handle.removeEventListener('pointercancel', up);
    row.classList.remove('dragging');
    // 依畫面順序重排（隱藏的條目留在原本相對位置之後）
    const p = preset();
    const shown = [...list.querySelectorAll('.pm')].map((r) => r.dataset.id);
    const shownSet = new Set(shown);
    const queue = shown.map((id) => p.prompt_order.find((o) => o.identifier === id));
    p.prompt_order = p.prompt_order.map((o) => (shownSet.has(o.identifier) ? queue.shift() : o));
    savePresets();
    renderPrompts();
  };
  handle.addEventListener('pointermove', move);
  handle.addEventListener('pointerup', up);
  handle.addEventListener('pointercancel', up);
}

let editingPrompt = null;
function openPromptSheet(id) {
  const pr = preset().prompts.find((x) => x.identifier === id);
  if (!pr) return;
  editingPrompt = pr;
  $('promptSheetTitle').textContent = '編輯：' + promptLabel(pr);
  const builtIn = id in { main: 1, nsfw: 1, jailbreak: 1, enhanceDefinitions: 1 };
  $('promptName').value = pr.name || '';
  $('promptName').parentElement.hidden = builtIn;
  $('promptContent').value = pr.content || '';
  setRole(pr.role || 'system');
  $('promptDelete').hidden = builtIn;
  $('promptSheet').hidden = false;
}
function setRole(role) {
  for (const b of $('promptRole').querySelectorAll('button')) b.classList.toggle('on', b.dataset.role === role);
}
$('promptRole').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || !editingPrompt) return;
  editingPrompt.role = b.dataset.role;
  setRole(b.dataset.role);
  savePresets();
});
$('promptContent').addEventListener('input', () => { if (editingPrompt) { editingPrompt.content = $('promptContent').value; savePresets(); } });
$('promptName').addEventListener('input', () => { if (editingPrompt) { editingPrompt.name = $('promptName').value; savePresets(); } });
function closePromptSheet() { $('promptSheet').hidden = true; editingPrompt = null; renderPrompts(); }
$('promptDone').onclick = closePromptSheet;
$('promptSheet').addEventListener('click', (e) => { if (e.target.id === 'promptSheet') closePromptSheet(); });
$('promptDelete').onclick = () => {
  if (!editingPrompt) return;
  const p = preset();
  const id = editingPrompt.identifier;
  p.prompts = p.prompts.filter((x) => x.identifier !== id);
  p.prompt_order = p.prompt_order.filter((o) => o.identifier !== id);
  savePresets();
  closePromptSheet();
  toast('已刪除條目');
};
$('addPrompt').onclick = () => {
  const p = preset();
  const id = 'custom_' + Date.now().toString(36);
  p.prompts.push({ identifier: id, name: '新提示詞', role: 'system', content: '', system_prompt: false });
  const hi = p.prompt_order.findIndex((o) => o.identifier === 'chatHistory');
  const entry = { identifier: id, enabled: true };
  if (hi >= 0) p.prompt_order.splice(hi, 0, entry); else p.prompt_order.push(entry);
  savePresets();
  renderPrompts();
  openPromptSheet(id);
};

// ---------- 匯入、匯出、另存、還原 ----------
function uniqueName(base) {
  let name = base || '新預設';
  let n = 2;
  while (presets[name]) name = `${base} (${n++})`;
  return name;
}

$('presetFile').onchange = async (e) => {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const raw = JSON.parse(await f.text());
    const p = importPreset(raw);
    const name = uniqueName(String(f.name || '匯入的預設').replace(/\.json$/i, ''));
    presets[name] = p;
    presetName = name;
    savePresets();
    renderPresetPage();
    toast(`已匯入「${name}」`);
  } catch (err) {
    toast('匯入失敗：' + (err.message || err));
  }
};

window.__nativeSaved = (ok) => toast(ok ? '已匯出' : '沒有匯出');
$('presetExport').onclick = () => {
  const text = JSON.stringify(exportPreset(preset()), null, 4);
  const fileName = presetName.replace(/[\\/:*?"<>|]/g, '_') + '.json';
  if (hasNative() && window.NativeBridge.saveFile) {
    window.NativeBridge.saveFile(fileName, text);
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};

$('presetSaveAs').onclick = () => {
  $('newPresetName').value = uniqueName(presetName === BUILTIN_PRESET_NAME ? '我的預設' : presetName);
  $('nameSheet').hidden = false;
  $('newPresetName').focus();
};
$('nameCancel').onclick = () => { $('nameSheet').hidden = true; };
$('nameOk').onclick = () => {
  const name = $('newPresetName').value.trim();
  if (!name) return;
  if (presets[name]) { toast('已經有同名的預設'); return; }
  presets[name] = JSON.parse(JSON.stringify(preset()));
  presetName = name;
  savePresets();
  $('nameSheet').hidden = true;
  renderPresetPage();
  toast(`已另存為「${name}」`);
};

let deleteArmed = 0;
$('presetReset').onclick = () => {
  if (presetName !== BUILTIN_PRESET_NAME && Date.now() - deleteArmed > 3000) {
    deleteArmed = Date.now();
    $('presetReset').textContent = '再按一次刪除';
    setTimeout(() => { if ($('presetReset').textContent === '再按一次刪除') $('presetReset').textContent = '刪除'; }, 3000);
    return;
  }
  deleteArmed = 0;
  if (presetName === BUILTIN_PRESET_NAME) {
    presets[BUILTIN_PRESET_NAME] = defaultPreset();
    toast('內建預設已還原');
  } else {
    delete presets[presetName];
    toast(`已刪除「${presetName}」`);
    presetName = BUILTIN_PRESET_NAME;
  }
  savePresets();
  renderPresetPage();
};
