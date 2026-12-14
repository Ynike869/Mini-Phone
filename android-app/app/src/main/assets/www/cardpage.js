// 角色卡頁：看角色資料、開始聊天、開新聊天、刪除角色。
/* global $, el, card:writable, chat:writable, chars:writable, chats, viewCharId, charById, chatsOf, saveChars, startChat, newChat, openChat, toast, paintAvatar, LS */

function viewedChar() { return charById(viewCharId) || card; }

function renderCard() {
  const c = viewedChar();
  const av = $('cardAvatar');
  if (c.avatar) { av.style.backgroundImage = `url("${c.avatar}")`; av.textContent = ''; } else { av.style.backgroundImage = ''; av.textContent = c.name.slice(0, 1); }
  $('cardName').textContent = c.name;
  const tags = $('cardTags');
  tags.textContent = '';
  const tagList = [...(c.id === 'default' ? ['默認角色'] : []), ...c.tags, c.spec === 'chara_card_v3' ? '酒館 V3 格式' : c.spec === 'chara_card_v2' ? '酒館 V2 格式' : '酒館 V1 格式'];
  for (const t of [...new Set(tagList)]) tags.appendChild(el('em', '', t));
  const secs = $('cardSections');
  secs.textContent = '';
  const rows = [
    ['簡介', c.description], ['個性', c.personality], ['情境', c.scenario],
    ['開場白', c.first_mes], ['對話範例', c.mes_example.replace(/<START>\s*/gi, '')],
    ['系統提示', c.system_prompt], ['作者備註', c.creator_notes],
  ];
  for (const [label, text] of rows) {
    if (!text) continue;
    const s = el('div', 'sec');
    s.appendChild(el('b', '', label));
    s.appendChild(document.createTextNode(text));
    secs.appendChild(s);
  }
  $('chatCount').textContent = `和 ${c.name} 有 ${chatsOf(c.id).length} 段聊天`;
  $('deleteChar').hidden = c.id === 'default';
  $('deleteChar').textContent = '刪除這個角色';
}

$('startChatBtn').onclick = () => startChat(viewedChar().id);
$('restartChat').onclick = () => { openChat(newChat(viewedChar().id)); toast('已開新的聊天'); };
let delArmed = 0;
$('deleteChar').onclick = () => {
  const c = viewedChar();
  if (c.id === 'default') return;
  if (Date.now() - delArmed > 3000) {
    delArmed = Date.now();
    $('deleteChar').textContent = '再按一次刪除（聊天紀錄也會一起刪掉）';
    return;
  }
  delArmed = 0;
  chars = chars.filter((x) => x.id !== c.id);
  for (const ch of chatsOf(c.id)) delete chats[ch.id];
  if (chat && chat.charId === c.id) { chat = null; LS.set('currentChat', ''); }
  if (card.id === c.id) card = chars[0];
  saveChars();
  LS.set('chats', chats);
  toast(`已刪除「${c.name}」`);
  location.hash = 'chars';
};
