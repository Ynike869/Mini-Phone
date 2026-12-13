// 預設：取樣參數、回覆長度、上下文、思考強度、提示詞條目。
// 欄位名稱跟酒館（SillyTavern）的聊天補全預設一樣，方便匯入／匯出。
/* eslint-disable no-unused-vars */

// 內建提示詞，內容與順序照酒館 default/content/presets/openai/Default.json
const ST_DEFAULT_PROMPTS = [
  { identifier: 'main', name: 'Main Prompt', system_prompt: true, role: 'system', content: "Write {{char}}'s next reply in a fictional chat between {{char}} and {{user}}." },
  { identifier: 'nsfw', name: 'Auxiliary Prompt', system_prompt: true, role: 'system', content: '' },
  { identifier: 'dialogueExamples', name: 'Chat Examples', system_prompt: true, marker: true },
  { identifier: 'jailbreak', name: 'Post-History Instructions', system_prompt: true, role: 'system', content: '' },
  { identifier: 'chatHistory', name: 'Chat History', system_prompt: true, marker: true },
  { identifier: 'worldInfoAfter', name: 'World Info (after)', system_prompt: true, marker: true },
  { identifier: 'worldInfoBefore', name: 'World Info (before)', system_prompt: true, marker: true },
  { identifier: 'enhanceDefinitions', name: 'Enhance Definitions', system_prompt: true, role: 'system', marker: false,
    content: "If you have more knowledge of {{char}}, add to the character's lore and personality to enhance them but keep the Character Sheet's definitions absolute." },
  { identifier: 'charDescription', name: 'Char Description', system_prompt: true, marker: true },
  { identifier: 'charPersonality', name: 'Char Personality', system_prompt: true, marker: true },
  { identifier: 'scenario', name: 'Scenario', system_prompt: true, marker: true },
  { identifier: 'personaDescription', name: 'Persona Description', system_prompt: true, marker: true },
];
const ST_DEFAULT_ORDER = [
  { identifier: 'main', enabled: true },
  { identifier: 'worldInfoBefore', enabled: true },
  { identifier: 'personaDescription', enabled: true },
  { identifier: 'charDescription', enabled: true },
  { identifier: 'charPersonality', enabled: true },
  { identifier: 'scenario', enabled: true },
  { identifier: 'enhanceDefinitions', enabled: false },
  { identifier: 'nsfw', enabled: true },
  { identifier: 'worldInfoAfter', enabled: true },
  { identifier: 'dialogueExamples', enabled: true },
  { identifier: 'chatHistory', enabled: true },
  { identifier: 'jailbreak', enabled: true },
];

// 中文顯示名稱（只影響畫面，匯出時保留原本的 name）
const PROMPT_LABELS = {
  main: '主要提示', nsfw: '輔助提示', jailbreak: '後置指令', enhanceDefinitions: '增強定義',
  charDescription: '角色描述', charPersonality: '角色個性', scenario: '情境',
  dialogueExamples: '對話範例', chatHistory: '聊天紀錄',
  worldInfoBefore: '世界書（前）', worldInfoAfter: '世界書（後）', personaDescription: '使用者人設',
};
// 之後才會做的功能：先保留在資料裡（匯出不會掉），但不顯示
const HIDDEN_PROMPTS = new Set(['worldInfoBefore', 'worldInfoAfter', 'personaDescription']);

const REASONING_EFFORTS = [
  { id: 'auto', label: '自動（不指定）' },
  { id: 'min', label: '最低' },
  { id: 'low', label: '低' },
  { id: 'medium', label: '中' },
  { id: 'high', label: '高' },
  { id: 'max', label: '最高' },
];

const BUILTIN_PRESET_NAME = '內建預設';

function defaultPreset() {
  return {
    temperature: 1,
    top_p: 1,
    top_k: 0,
    min_p: 0,
    frequency_penalty: 0,
    presence_penalty: 0,
    repetition_penalty: 1,
    max_tokens: 300,
    max_context: 4095,
    max_context_unlocked: false,
    stream: true,
    reasoning_effort: 'auto',
    show_thoughts: true,
    prompts: JSON.parse(JSON.stringify(ST_DEFAULT_PROMPTS)),
    prompt_order: JSON.parse(JSON.stringify(ST_DEFAULT_ORDER)),
  };
}

const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : (typeof v === 'string' && v.trim() !== '' && isFinite(+v) ? +v : d));

/** 匯入：支援酒館的聊天補全預設、文字補全預設，以及本 App 自己匯出的檔案 */
function importPreset(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('不是預設檔');
  const p = defaultPreset();
  const isChat = Array.isArray(raw.prompts) || 'openai_max_context' in raw || 'stream_openai' in raw;
  const isText = 'temp' in raw || 'rep_pen' in raw || 'genamt' in raw;
  if (!isChat && !isText && !('max_context' in raw)) throw new Error('看不出是哪一種預設檔（需要酒館的聊天補全或文字補全預設）');

  p.temperature = num(raw.temperature ?? raw.temp, p.temperature);
  p.top_p = num(raw.top_p, p.top_p);
  p.top_k = num(raw.top_k, p.top_k);
  p.min_p = num(raw.min_p, p.min_p);
  p.frequency_penalty = num(raw.frequency_penalty ?? raw.freq_pen, p.frequency_penalty);
  p.presence_penalty = num(raw.presence_penalty ?? raw.presence_pen, p.presence_penalty);
  p.repetition_penalty = num(raw.repetition_penalty ?? raw.rep_pen, p.repetition_penalty);
  p.max_tokens = num(raw.openai_max_tokens ?? raw.genamt ?? raw.max_tokens, p.max_tokens);
  p.max_context = num(raw.openai_max_context ?? raw.max_length ?? raw.max_context, p.max_context);
  p.max_context_unlocked = !!(raw.max_context_unlocked ?? p.max_context_unlocked);
  p.stream = !!(raw.stream_openai ?? raw.streaming ?? raw.stream ?? p.stream);
  if (typeof raw.reasoning_effort === 'string' && REASONING_EFFORTS.some((e) => e.id === raw.reasoning_effort)) p.reasoning_effort = raw.reasoning_effort;
  if ('show_thoughts' in raw) p.show_thoughts = !!raw.show_thoughts;

  if (Array.isArray(raw.prompts)) {
    p.prompts = raw.prompts.filter((x) => x && x.identifier).map((x) => ({ ...x }));
    // 缺的內建條目補回來，避免匯入舊預設後少了「聊天紀錄」之類的
    for (const d of ST_DEFAULT_PROMPTS) if (!p.prompts.some((x) => x.identifier === d.identifier)) p.prompts.push({ ...d });
    let order = null;
    if (Array.isArray(raw.prompt_order)) {
      const pick = raw.prompt_order.find((o) => o.character_id === 100001) || raw.prompt_order.find((o) => o.character_id === 100000) || raw.prompt_order[0];
      if (pick && Array.isArray(pick.order)) order = pick.order;
      else if (raw.prompt_order[0] && raw.prompt_order[0].identifier) order = raw.prompt_order;
    }
    if (order) {
      p.prompt_order = order.filter((o) => o && p.prompts.some((x) => x.identifier === o.identifier)).map((o) => ({ identifier: o.identifier, enabled: o.enabled !== false }));
      for (const x of p.prompts) if (!p.prompt_order.some((o) => o.identifier === x.identifier)) p.prompt_order.push({ identifier: x.identifier, enabled: false });
    }
  }
  return p;
}

/** 匯出成酒館也能匯入的聊天補全預設格式 */
function exportPreset(p) {
  return {
    temperature: p.temperature,
    frequency_penalty: p.frequency_penalty,
    presence_penalty: p.presence_penalty,
    top_p: p.top_p,
    top_k: p.top_k,
    min_p: p.min_p,
    repetition_penalty: p.repetition_penalty,
    openai_max_context: p.max_context,
    openai_max_tokens: p.max_tokens,
    max_context_unlocked: p.max_context_unlocked,
    stream_openai: p.stream,
    reasoning_effort: p.reasoning_effort,
    show_thoughts: p.show_thoughts,
    prompts: p.prompts,
    prompt_order: [{ character_id: 100001, order: p.prompt_order }],
  };
}

function promptLabel(pr) {
  return PROMPT_LABELS[pr.identifier] || pr.name || pr.identifier;
}
