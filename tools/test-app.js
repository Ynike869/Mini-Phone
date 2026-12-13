// 自動測試：用假伺服器測每一種連線來源，再實際操作介面並截圖。
// 用法：node tools/test-app.js [截圖資料夾]
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const path = require('path');
const zlib = require('zlib');
const fs = require('fs');

const PORT = 8787;
const M = `http://127.0.0.1:${PORT}`;
const OUT = process.argv[2] || '/tmp/miniphone-shots';
fs.mkdirSync(OUT, { recursive: true });

function pngWithCard(json) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(2, 0); ihdr.writeUInt32BE(2, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.from([0, 200, 120, 160, 200, 120, 160, 0, 120, 140, 220, 120, 140, 220]);
  const text = Buffer.concat([Buffer.from('chara\0'), Buffer.from(Buffer.from(JSON.stringify(json)).toString('base64'))]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('tEXt', text), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

let srv;
process.on('exit', () => srv && srv.kill());
process.on('unhandledRejection', (e) => { console.error(e.message); process.exit(1); });
(async () => {
  srv = spawn('node', [path.join(__dirname, 'mock-server.js'), String(PORT)], { stdio: 'inherit' });
  await new Promise((r) => setTimeout(r, 600));
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.goto(`${M}/app/index.html`);
  let fails = 0;
  const check = (ok, name, info = '') => { console.log(`${ok ? '✓' : '✗'} ${name} ${info}`); if (!ok) fails++; };

  // 1. 每一種來源都送一次
  const results = await page.evaluate(async (M) => {
    const card = normalizeCard(DEFAULT_CARD);
    const out = [];
    for (const g of PROVIDER_GROUPS) {
      for (const p of g.providers) {
        let url = M;
        if (['openai', 'claude'].includes(p.kind)) url = M + '/v1';
        if (p.kind === 'horde') url = M + '/api';
        const conn = { source: p.id, url, key: 'k', model: p.noModelList ? (p.models || ['dep'])[0] : 'test-model-a', maxTokens: 30 };
        const r = { id: p.id };
        try { r.reply = await generate(conn, card, [{ role: 'assistant', content: card.first_mes }, { role: 'user', content: '哈囉' }]); } catch (e) { r.err = e.message; }
        if (!p.noModelList) { try { r.models = await listModels(conn); } catch (e) { r.modelErr = e.message; } }
        out.push(r);
      }
    }
    return out;
  }, M);
  for (const r of results) {
    const okReply = r.reply && r.reply.text && !/User:/.test(r.reply.text);
    const okModels = r.modelErr == null && (r.models === undefined || r.models.length > 0);
    check(okReply && okModels, r.id, r.err || r.modelErr || `「${r.reply && r.reply.text}」 模型 ${r.models ? r.models.length : '—'}`);
  }

  // 2. 錯誤情況
  const errs = await page.evaluate(async (M) => {
    const card = normalizeCard(DEFAULT_CARD);
    const h = [{ role: 'user', content: 'hi' }];
    const t = async (conn) => { try { await generate(conn, card, h); return 'no error'; } catch (e) { return e.message; } };
    return {
      badKey: await t({ source: 'openai', url: M + '/v1', key: 'bad', model: 'x' }),
      missingModel: await t({ source: 'openai', url: M + '/v1', key: 'k', model: 'missing-model' }),
      noServer: await t({ source: 'custom', url: 'http://127.0.0.1:1/v1', key: '', model: 'x' }),
      noKey: await t({ source: 'claude', url: M + '/v1', key: '', model: 'x' }),
    };
  }, M);
  check(/401/.test(errs.badKey) && /金鑰無效/.test(errs.badKey), '錯誤：金鑰錯', errs.badKey.split('\n')[0]);
  check(/404/.test(errs.missingModel), '錯誤：模型不存在', errs.missingModel.split('\n')[0]);
  check(/連不上/.test(errs.noServer), '錯誤：伺服器不在', errs.noServer.split('\n')[0]);
  check(/金鑰/.test(errs.noKey), '錯誤：沒填金鑰', errs.noKey);

  // 3. 確認 Claude 送出的格式
  await page.evaluate(() => fetch('/__log'));
  await page.evaluate(async (M) => { await generate({ source: 'claude', url: M + '/v1', key: 'k', model: 'claude-x', maxTokens: 30 }, normalizeCard(DEFAULT_CARD), [{ role: 'assistant', content: 'hi' }, { role: 'user', content: 'yo' }]); }, M);
  const log = await page.evaluate(() => fetch('/__log').then((r) => r.json()));
  const claudeReq = log.find((x) => x.path === '/v1/messages');
  check(claudeReq && claudeReq.headers['anthropic-version'] && claudeReq.body.max_tokens === 30 && claudeReq.body.system.includes('小悠'), 'Claude 請求格式');

  // 4. 介面操作：設定 → 測試連線 → 聊天
  await page.screenshot({ path: `${OUT}/1-chat-start.png` });
  await page.click('[data-go="settings"]'); await page.waitForSelector('#settings:not([hidden])');
  await page.selectOption('#source', 'custom');
  await page.fill('#url', M + '/v1');
  await page.dispatchEvent('#url', 'change');
  await page.fill('#key', 'sk-test-1234');
  await page.dispatchEvent('#key', 'change');
  await page.click('#fetchModels');
  await page.waitForFunction(() => /取得 30 個模型/.test(document.getElementById('modelHint').textContent));
  check(await page.textContent('#modelText') === 'test-model-a', '取得清單後自動選第一個模型');
  await page.click('#modelBtn');
  check(await page.$$eval('#modelOptions .opt', (x) => x.length) === 30, '模型選單顯示全部 30 個');
  await page.screenshot({ path: `${OUT}/2a-model-sheet.png` });
  await page.fill('#modelSearch', 'gemini-2-');
  check(await page.$$eval('#modelOptions .opt:not(.custom)', (x) => x.length) === 1, '搜尋篩選');
  await page.fill('#modelSearch', 'my-own-model');
  await page.click('.opt.custom');
  check(await page.textContent('#modelText') === 'my-own-model', '直接輸入清單外的模型');
  await page.click('#modelBtn');
  await page.click('#modelOptions .opt >> text=test-model-a');
  check(await page.textContent('#modelText') === 'test-model-a' && await page.isHidden('#modelSheet'), '點選清單裡的模型');
  await page.click('#testBtn');
  await page.waitForSelector('#testResult.ok, #testResult.bad');
  const tr = await page.textContent('#testResult');
  check(/連線成功/.test(tr), '測試連線', tr.replace(/\n/g, ' / '));
  await page.screenshot({ path: `${OUT}/2-settings.png` });

  await page.click('section:not([hidden]) [data-back]'); await page.waitForSelector('#chat:not([hidden])');
  await page.fill('#input', '哈囉，聽得到嗎？');
  await page.click('#send');
  await page.waitForFunction(() => document.querySelectorAll('.m.ai').length >= 2 && !document.querySelector('.typing'));
  const last = await page.$$eval('.m.ai .bb', (b) => b[b.length - 1].textContent);
  check(last === '聽得到！連線正常～', '聊天收到回覆', last);
  const meta = await page.$$eval('.meta', (b) => b[b.length - 1].textContent);
  check(/test-model-a · 9 tokens/.test(meta) && /重新生成/.test(meta), '回覆下方顯示模型與 tokens', meta);
  check(/已連線/.test(await page.textContent('#chatStatus')), '標題顯示已連線');

  // 錯誤 → 顯示錯誤與重試
  await page.evaluate(() => { localStorage.setItem('mp.key.custom', 'bad'); });
  await page.fill('#input', '再一次');
  await page.click('#send');
  await page.waitForSelector('.err');
  check(/401/.test(await page.textContent('.err')), '聊天顯示錯誤（401）');
  await page.screenshot({ path: `${OUT}/3-chat-error.png` });
  await page.evaluate(() => { localStorage.setItem('mp.key.custom', 'sk-ok'); });
  await page.click('.err button');
  await page.waitForFunction(() => !document.querySelector('.err') && !document.querySelector('.typing'));
  check(true, '重試後恢復');
  // 重新生成
  const before = await page.$$eval('.m', (x) => x.length);
  await page.click('.meta button');
  await page.waitForFunction(() => !document.querySelector('.typing'));
  check(await page.$$eval('.m', (x) => x.length) === before, '重新生成不會多出訊息');
  await page.screenshot({ path: `${OUT}/4-chat.png` });

  // 重新整理後保留
  await page.reload();
  check(await page.$$eval('.m', (x) => x.length) === before, '重開後對話還在');

  // 5. 角色卡：預設 → 匯入 PNG → 換回
  await page.click('[data-go="card"]'); await page.waitForSelector('#card:not([hidden])');
  check(await page.textContent('#cardName') === '小悠', '默認角色卡是小悠');
  await page.screenshot({ path: `${OUT}/5-card.png`, fullPage: false });
  const pngPath = `${OUT}/test-card.png`;
  fs.writeFileSync(pngPath, pngWithCard({ spec: 'chara_card_v2', spec_version: '2.0', data: { name: '測試貓', description: '一隻貓', first_mes: '喵～我是{{char}}', tags: ['貓'] } }));
  await page.setInputFiles('#importFile', pngPath);
  await page.waitForFunction(() => document.getElementById('cardName').textContent === '測試貓');
  check(true, '匯入 PNG 角色卡');
  await page.click('section:not([hidden]) [data-back]'); await page.waitForSelector('#chat:not([hidden])');
  const greet = await page.$$eval('.m.ai .bb', (b) => b[0].textContent);
  check(greet === '喵～我是測試貓', '匯入後開場白換成新角色', greet);
  await page.click('[data-go="card"]'); await page.waitForSelector('#card:not([hidden])');
  await page.click('#resetCard');
  check(await page.textContent('#cardName') === '小悠', '換回默認角色');

  // 6. 文字補全頁籤
  await page.goto(`${M}/app/index.html#settings`);
  await page.selectOption('#apiType', 'text');
  check(await page.inputValue('#source') === 'koboldcpp', '切到文字補全');
  await page.screenshot({ path: `${OUT}/6-settings-text.png` });
  await page.selectOption('#apiType', 'novelai');
  check(await page.isHidden('#sourceField'), '選 NovelAI 時不顯示來源');
  await page.screenshot({ path: `${OUT}/7-settings-novelai.png` });
  await page.selectOption('#apiType', 'chat');
  check(await page.inputValue('#source') === 'custom', '切回聊天補全時記得原本的來源');

  check(errors.length === 0, '頁面沒有 JS 錯誤', errors.join(' | '));
  await browser.close();
  srv.kill();
  console.log(fails ? `\n${fails} 項失敗` : '\n全部通過');
  process.exit(fails ? 1 : 0);
})();
