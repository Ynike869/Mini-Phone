// 組合要送出的提示詞：照預設裡「提示詞條目」的順序與開關，並依「最大上下文」裁掉最舊的聊天紀錄。
/* global HIDDEN_PROMPTS */
/* eslint-disable no-unused-vars */

const USER_NAME = 'User';

function applyMacros(text, card, extra = {}) {
  let t = String(text || '');
  for (const [k, v] of Object.entries(extra)) t = t.split(`{{${k}}}`).join(v);
  return t
    .replace(/\{\{char\}\}|<BOT>/gi, card.name)
    .replace(/\{\{user\}\}|<USER>/gi, USER_NAME);
}

/** 粗估 token 數：中日韓字一字約 1 token，其他文字約 3.6 字元 1 token */
function estimateTokens(text) {
  const s = String(text || '');
  const cjk = (s.match(/[぀-ヿ㐀-鿿가-힯＀-￯]/g) || []).length;
  return Math.ceil(cjk + (s.length - cjk) / 3.6);
}
const msgTokens = (m) => estimateTokens(m.content) + 4;

/**
 * history: [{role:'user'|'assistant', content}]（最舊在前）
 * 回傳 { messages:[{role:'system'|'user'|'assistant', content}], used, maxContext, keptHistory, totalHistory }
 */
function buildPrompt(preset, card, history) {
  const byId = Object.fromEntries(preset.prompts.map((p) => [p.identifier, p]));
  const before = [];
  const after = [];
  let target = before;
  let sawHistory = false;

  const push = (role, content) => {
    const c = String(content || '').trim();
    if (c) target.push({ role: role || 'system', content: c });
  };

  for (const o of preset.prompt_order) {
    if (!o.enabled || HIDDEN_PROMPTS.has(o.identifier)) continue;
    const pr = byId[o.identifier];
    if (!pr) continue;
    switch (o.identifier) {
      case 'chatHistory':
        sawHistory = true;
        target = after;
        break;
      case 'main': {
        // 跟酒館一樣：角色卡有自己的系統提示就優先用它，{{original}} 代表預設裡的內容
        const base = applyMacros(pr.content, card);
        push(pr.role, card.system_prompt ? applyMacros(card.system_prompt, card, { original: base }) : base);
        break;
      }
      case 'jailbreak': {
        const base = applyMacros(pr.content, card);
        push(pr.role, card.post_history_instructions ? applyMacros(card.post_history_instructions, card, { original: base }) : base);
        break;
      }
      case 'charDescription': push('system', applyMacros(card.description, card)); break;
      case 'charPersonality': push('system', card.personality ? `${card.name}'s personality: ${applyMacros(card.personality, card)}` : ''); break;
      case 'scenario': push('system', card.scenario ? `Scenario: ${applyMacros(card.scenario, card)}` : ''); break;
      case 'dialogueExamples': {
        const ex = applyMacros(card.mes_example, card).split(/<START>/i).map((x) => x.trim()).filter(Boolean);
        for (const block of ex) push('system', '[Example Chat]\n' + block);
        break;
      }
      default:
        if (!pr.marker) push(pr.role, applyMacros(pr.content, card));
    }
  }

  const maxContext = Math.max(256, preset.max_context);
  const fixed = [...before, ...after].reduce((n, m) => n + msgTokens(m), 0);
  let budget = maxContext - preset.max_tokens - fixed;
  const kept = [];
  for (let i = history.length - 1; i >= 0; i--) {
    const m = { role: history[i].role === 'user' ? 'user' : 'assistant', content: history[i].content };
    const t = msgTokens(m);
    // 至少留住最後一則（不然根本沒東西可回）
    if (t > budget && kept.length) break;
    budget -= t;
    kept.unshift(m);
  }
  const messages = sawHistory ? [...before, ...kept, ...after] : [...before, ...after, ...kept];
  return {
    messages,
    used: messages.reduce((n, m) => n + msgTokens(m), 0),
    maxContext,
    keptHistory: kept.length,
    totalHistory: history.length,
  };
}

/** 文字補全用：把訊息接成一整段文字，最後接上「角色名:」讓模型接著寫 */
function messagesToText(messages, card) {
  const lines = messages.map((m) => (m.role === 'system' ? m.content : `${m.role === 'user' ? USER_NAME : card.name}: ${m.content}`));
  return `${lines.join('\n')}\n${card.name}:`;
}

/** Claude、Gemini 用：開頭連續的系統訊息當 system，其餘系統訊息改成 user；合併相鄰同角色；第一則一定是 user */
function splitSystem(messages) {
  const sys = [];
  let i = 0;
  while (i < messages.length && messages[i].role === 'system') sys.push(messages[i++].content);
  const out = [];
  for (const m of messages.slice(i)) {
    const role = m.role === 'assistant' ? 'assistant' : 'user';
    if (out.length && out[out.length - 1].role === role) out[out.length - 1].content += '\n\n' + m.content;
    else out.push({ role, content: m.content });
  }
  if (!out.length || out[0].role !== 'user') out.unshift({ role: 'user', content: '[Start a new Chat]' });
  return { system: sys.join('\n\n'), messages: out };
}

/** 把 <think>…</think> 從正文拆出來（本機模型、部分服務會這樣回） */
function splitThinkTags(text) {
  const m = /^\s*<think(?:ing)?>([\s\S]*?)(<\/think(?:ing)?>|$)([\s\S]*)$/i.exec(text || '');
  if (!m) return { text, reasoning: '', open: false };
  return { reasoning: m[1].trim(), text: (m[3] || '').replace(/^\s+/, ''), open: !m[2] };
}
