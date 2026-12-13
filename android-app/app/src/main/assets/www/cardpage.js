// 角色卡頁。
/* global $, el, card:writable, chat:writable, LS, DEFAULT_CARD, normalizeCard, importCardFile, freshChat, saveChat, toast, paintAvatar */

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

