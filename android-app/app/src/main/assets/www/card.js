// 角色卡：默認角色「小悠」，以及匯入酒館角色卡（PNG 內嵌 chara / ccv3，或 JSON）。
/* eslint-disable no-unused-vars */

const DEFAULT_CARD = {
  spec: 'chara_card_v2',
  spec_version: '2.0',
  data: {
    name: '小悠',
    description: '{{char}} 是住在小手機裡的活潑助理，回話很短，用來確認 AI 有沒有接通。',
    personality: '開朗、簡潔、愛用「～」。',
    scenario: '{{user}} 剛裝好小手機，正在測試聊天功能。',
    first_mes: '你好呀，我是小悠！這是測試用的默認角色，跟我說句話就能確認 API 有沒有接通喔。',
    mes_example: '<START>\n{{user}}：在嗎？\n{{char}}：在喔～',
    creator_notes: '小手機內建的測試角色。',
    system_prompt: '',
    post_history_instructions: '',
    alternate_greetings: [],
    tags: ['默認角色', '測試用'],
    creator: '小手機',
    character_version: '1.0',
    extensions: {},
  },
};

/** 把 V1 / V2 / V3 卡片整理成 V2 的 data 物件 */
function normalizeCard(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('不是角色卡格式');
  const d = raw.data && typeof raw.data === 'object' ? raw.data : raw;
  if (!d.name) throw new Error('角色卡缺少名字（name）');
  return {
    name: String(d.name),
    description: String(d.description || ''),
    personality: String(d.personality || ''),
    scenario: String(d.scenario || ''),
    first_mes: String(d.first_mes || ''),
    mes_example: String(d.mes_example || ''),
    system_prompt: String(d.system_prompt || ''),
    post_history_instructions: String(d.post_history_instructions || ''),
    creator_notes: String(d.creator_notes || ''),
    tags: Array.isArray(d.tags) ? d.tags.map(String) : [],
    spec: raw.spec || 'chara_card_v1',
  };
}

function utf8FromBase64(b64) {
  const bin = atob(b64.replace(/\s+/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8').decode(bytes);
}

/** 從 PNG 的 tEXt 區塊讀出 chara / ccv3 */
function readPngCard(buf) {
  const u8 = new Uint8Array(buf);
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (!sig.every((v, i) => u8[i] === v)) throw new Error('不是 PNG 圖檔');
  const dv = new DataView(buf);
  const found = {};
  let pos = 8;
  while (pos + 8 <= u8.length) {
    const len = dv.getUint32(pos);
    const type = String.fromCharCode(u8[pos + 4], u8[pos + 5], u8[pos + 6], u8[pos + 7]);
    if (type === 'tEXt') {
      const chunk = u8.subarray(pos + 8, pos + 8 + len);
      const zero = chunk.indexOf(0);
      const keyword = new TextDecoder('latin1').decode(chunk.subarray(0, zero)).toLowerCase();
      if (keyword === 'chara' || keyword === 'ccv3') found[keyword] = new TextDecoder('latin1').decode(chunk.subarray(zero + 1));
    }
    if (type === 'IEND') break;
    pos += 12 + len;
  }
  const text = found.ccv3 || found.chara;
  if (!text) throw new Error('這張圖裡沒有角色卡資料');
  return JSON.parse(utf8FromBase64(text));
}

/** 把頭像縮成 256px，避免存太大 */
function shrinkImage(blob, size = 256) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      const s = Math.min(1, size / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * s);
      c.height = Math.round(img.height * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(''); };
    img.src = url;
  });
}

async function importCardFile(file) {
  const buf = await file.arrayBuffer();
  const head = new Uint8Array(buf.slice(0, 4));
  if (head[0] === 137 && head[1] === 80) {
    const card = normalizeCard(readPngCard(buf));
    card.avatar = await shrinkImage(new Blob([buf], { type: 'image/png' }));
    return card;
  }
  const text = new TextDecoder('utf-8').decode(buf);
  return normalizeCard(JSON.parse(text));
}
