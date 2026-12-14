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

  // 1. 每一種來源都送一次（串流、不串流各一次）
  const results = await page.evaluate(async (M) => {
    const card = normalizeCard(DEFAULT_CARD);
    const out = [];
    for (const stream of [false, true]) {
      for (const g of PROVIDER_GROUPS) {
        for (const p of g.providers) {
          let url = M;
          if (['openai', 'claude'].includes(p.kind)) url = M + '/v1';
          if (p.kind === 'horde') url = M + '/api';
          const conn = { source: p.id, url, key: 'k', model: p.noModelList ? (p.models || ['dep'])[0] : 'test-model-a' };
          const preset = defaultPreset();
          preset.stream = stream;
          const r = { id: p.id + (stream ? '（串流）' : ''), updates: 0 };
          try { r.reply = await generate(conn, preset, card, [{ role: 'assistant', content: card.first_mes }, { role: 'user', content: '哈囉' }], { onUpdate: () => r.updates++ }); } catch (e) { r.err = e.message; }
          if (!stream && !p.noModelList) { try { r.models = await listModels(conn); } catch (e) { r.modelErr = e.message; } }
          r.streams = stream && supportsStream(p.id);
          out.push(r);
        }
      }
    }
    return out;
  }, M);
  for (const r of results) {
    const okReply = r.reply && r.reply.text && !/User:/.test(r.reply.text);
    const okModels = r.modelErr == null && (r.models === undefined || r.models.length > 0);
    const okStream = !r.streams || r.updates >= 2;
    check(okReply && okModels && okStream, r.id, r.err || r.modelErr || `「${r.reply && r.reply.text}」 模型 ${r.models ? r.models.length : '—'}${r.streams ? ` 更新 ${r.updates} 次` : ''}`);
  }

  // 2. 錯誤情況
  const errs = await page.evaluate(async (M) => {
    const card = normalizeCard(DEFAULT_CARD);
    const h = [{ role: 'user', content: 'hi' }];
    const t = async (conn, stream) => { const pr = defaultPreset(); pr.stream = !!stream; try { await generate(conn, pr, card, h); return 'no error'; } catch (e) { return e.message; } };
    return {
      badKey: await t({ source: 'openai', url: M + '/v1', key: 'bad', model: 'x' }),
      badKeyStream: await t({ source: 'openai', url: M + '/v1', key: 'bad', model: 'x' }, true),
      missingModel: await t({ source: 'openai', url: M + '/v1', key: 'k', model: 'missing-model' }),
      noServer: await t({ source: 'custom', url: 'http://127.0.0.1:1/v1', key: '', model: 'x' }, true),
      noKey: await t({ source: 'claude', url: M + '/v1', key: '', model: 'x' }),
    };
  }, M);
  check(/401/.test(errs.badKey) && /金鑰無效/.test(errs.badKey), '錯誤：金鑰錯', errs.badKey.split('\n')[0]);
  check(/401/.test(errs.badKeyStream), '錯誤：金鑰錯（串流）', errs.badKeyStream.split('\n')[0]);
  check(/404/.test(errs.missingModel), '錯誤：模型不存在', errs.missingModel.split('\n')[0]);
  check(/連不上/.test(errs.noServer), '錯誤：伺服器不在', errs.noServer.split('\n')[0]);
  check(/金鑰/.test(errs.noKey), '錯誤：沒填金鑰', errs.noKey);

  // 3. 請求格式、思考、上下文、預設匯入
  await page.evaluate(() => fetch('/__log'));
  const fmt = await page.evaluate(async (M) => {
    const card = normalizeCard(DEFAULT_CARD);
    const h = [{ role: 'assistant', content: 'hi' }, { role: 'user', content: 'yo' }];
    const out = {};
    const pr = defaultPreset(); pr.stream = false; pr.temperature = 0.7;
    await generate({ source: 'claude', url: M + '/v1', key: 'k', model: 'claude-x' }, pr, card, h);
    const pr2 = defaultPreset(); pr2.reasoning_effort = 'medium'; pr2.temperature = 0.7;
    out.claudeThink = await generate({ source: 'claude', url: M + '/v1', key: 'k', model: 'claude-x' }, pr2, card, h);
    out.oaiReasonStream = await generate({ source: 'custom', url: M + '/v1', key: 'k', model: 'reasoner' }, defaultPreset(), card, h);
    const ns = defaultPreset(); ns.stream = false;
    out.oaiReason = await generate({ source: 'custom', url: M + '/v1', key: 'k', model: 'reasoner' }, ns, card, h);
    out.thinkTag = await generate({ source: 'custom', url: M + '/v1', key: 'k', model: 'thinktag' }, ns, card, h);
    out.gemini = await generate({ source: 'makersuite', url: M, key: 'k', model: 'gemini-2.5-flash' }, defaultPreset(), card, h);
    const eff = defaultPreset(); eff.stream = false; eff.reasoning_effort = 'high';
    await generate({ source: 'openai', url: M + '/v1', key: 'k', model: 'o-test' }, eff, card, h);
    // 上下文裁切
    const small = defaultPreset(); small.max_context = 600; small.max_tokens = 100;
    const long = Array.from({ length: 40 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `第 ${i} 則訊息，內容有點長長長長長長長長長長長長長長長長長長長長` }));
    out.trim = buildPrompt(small, card, long);
    out.trimFirst = out.trim.messages.find((m) => m.role !== 'system');
    // 匯入酒館預設
    const st = { temperature: 0.8, openai_max_tokens: 500, openai_max_context: 8000, stream_openai: false, reasoning_effort: 'high', show_thoughts: false,
      prompts: [{ identifier: 'main', name: 'Main Prompt', role: 'system', content: 'MAIN-X' }, { identifier: 'abc', name: 'My rule', role: 'system', content: 'Be nice' }, { identifier: 'chatHistory', name: 'Chat History', marker: true }],
      prompt_order: [{ character_id: 100000, order: [{ identifier: 'main', enabled: true }] }, { character_id: 100001, order: [{ identifier: 'abc', enabled: true }, { identifier: 'main', enabled: true }, { identifier: 'chatHistory', enabled: true }] }] };
    const imp = importPreset(st);
    out.imp = { t: imp.temperature, mt: imp.max_tokens, mc: imp.max_context, s: imp.stream, r: imp.reasoning_effort, order: imp.prompt_order.map((o) => o.identifier + (o.enabled ? '' : '-')).join(',') };
    out.impMsgs = buildPrompt(imp, card, [{ role: 'user', content: 'u' }]).messages.map((m) => m.content.slice(0, 10));
    out.roundTrip = JSON.stringify(importPreset(exportPreset(imp))) === JSON.stringify(imp);
    const tg = { temp: 0.5, rep_pen: 1.1, genamt: 200, max_length: 4096, top_k: 40 };
    const timp = importPreset(tg);
    out.textImp = [timp.temperature, timp.repetition_penalty, timp.max_tokens, timp.max_context, timp.top_k].join(',');
    return out;
  }, M);
  const log = await page.evaluate(() => fetch('/__log').then((r) => r.json()));
  const claudeReqs = log.filter((x) => x.path === '/v1/messages');
  check(claudeReqs[0] && claudeReqs[0].headers['anthropic-version'] && claudeReqs[0].body.max_tokens === 300 && claudeReqs[0].body.system.includes('小悠') && claudeReqs[0].body.temperature === 0.7 && claudeReqs[0].body.top_p === undefined, 'Claude 請求格式（只送改過的參數）');
  const ct = claudeReqs[1] && claudeReqs[1].body;
  check(ct && ct.thinking && ct.thinking.budget_tokens === 4096 && ct.max_tokens === 4396 && ct.temperature === undefined && ct.stream === true, 'Claude 思考強度換算');
  check(fmt.claudeThink.reasoning === '使用者在打招呼，簡短回應。' && fmt.claudeThink.text === '聽得到！連線正常～', 'Claude 串流思考內容', fmt.claudeThink.reasoning);
  check(fmt.oaiReasonStream.reasoning.length > 0 && fmt.oaiReasonStream.text === '聽得到！連線正常～', 'OpenAI 相容串流 reasoning_content');
  check(fmt.oaiReason.reasoning === '先想一想', 'OpenAI 相容 reasoning（不串流）');
  check(fmt.thinkTag.reasoning === '內心戲' && fmt.thinkTag.text === '回答在這', '<think> 標籤拆出來');
  check(fmt.gemini.reasoning === '想一下' && fmt.gemini.text === '聽得到！連線正常～', 'Gemini 串流思考');
  const gReq = log.find((x) => x.path.includes(':streamGenerateContent'));
  check(gReq && gReq.body.generationConfig.thinkingConfig.includeThoughts === true && gReq.body.generationConfig.maxOutputTokens === 300, 'Gemini 請求帶 includeThoughts');
  const oReq = log.find((x) => x.body && x.body.model === 'o-test');
  check(oReq && oReq.body.reasoning_effort === 'high' && oReq.body.max_completion_tokens === 300, 'OpenAI 送 reasoning_effort、max_completion_tokens');
  check(fmt.trim.keptHistory < 40 && fmt.trim.keptHistory > 0 && fmt.trim.used <= 600 && /第 39 則/.test(fmt.trim.messages[fmt.trim.messages.length - 1].content) && !/第 0 則/.test(JSON.stringify(fmt.trim.messages)), '超過上下文自動拿掉最舊的', `留下 ${fmt.trim.keptHistory}/40，${fmt.trim.used} tokens`);
  check(fmt.imp.t === 0.8 && fmt.imp.mt === 500 && fmt.imp.mc === 8000 && fmt.imp.s === false && fmt.imp.r === 'high' && fmt.imp.order.startsWith('abc,main,chatHistory'), '匯入酒館聊天補全預設', fmt.imp.order);
  check(fmt.impMsgs[0] === 'Be nice' && fmt.impMsgs[1] === 'MAIN-X', '匯入後提示詞順序生效', fmt.impMsgs.join(' | '));
  check(fmt.roundTrip, '匯出再匯入內容不變');
  check(fmt.textImp === '0.5,1.1,200,4096,40', '匯入酒館文字補全預設', fmt.textImp);

  // 4. 介面操作：設定 → 測試連線 → 聊天
  await page.screenshot({ path: `${OUT}/1-chat-start.png` });
  await page.click('section:not([hidden]) [data-go="settings"]'); await page.waitForSelector('#settings:not([hidden])');
  await page.selectOption('#apiType', 'chat');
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

  await page.click('section:not([hidden]) [data-back]'); await page.waitForSelector('#home:not([hidden])');
  check(/已連線/.test(await page.textContent('#homeStatus')), '首頁顯示連線狀態', await page.textContent('#homeStatus'));
  check(await page.$$eval('#charStrip .sc span', (x) => x.map((n) => n.textContent).join(',')) === '小悠,新角色', '常聊的角色列出小悠');
  await page.click('#charStrip .sc >> nth=0'); await page.waitForSelector('#chat:not([hidden])');
  await page.fill('#input', '哈囉，聽得到嗎？');
  await page.click('#send');
  await page.waitForFunction(() => document.querySelectorAll('.m.ai').length >= 2 && !document.getElementById('liveRow'));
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
  await page.waitForFunction(() => !document.querySelector('.err') && !document.getElementById('liveRow'));
  check(true, '重試後恢復');
  // 重新生成
  const before = await page.$$eval('.m', (x) => x.length);
  await page.click('.meta button');
  await page.waitForFunction(() => !document.getElementById('liveRow'));
  check(await page.$$eval('.m', (x) => x.length) === before, '重新生成不會多出訊息');
  await page.screenshot({ path: `${OUT}/4-chat.png` });

  // 重新整理後保留
  await page.reload();
  check(await page.$$eval('.m', (x) => x.length) === before, '重開後對話還在');

  // 4b. 流式輸出：看到字一段段出來、可以停止
  await page.evaluate(() => { const s = JSON.parse(localStorage.getItem('mp.settings')); s.per.custom.model = 'slow'; localStorage.setItem('mp.settings', JSON.stringify(s)); });
  await page.reload();
  await page.fill('#input', '說個長故事');
  await page.click('#send');
  await page.waitForFunction(() => { const r = document.getElementById('liveRow'); return r && /字1\d/.test(r.textContent); });
  check(await page.isVisible('#liveRow .cursor'), '串流中顯示游標');
  check(await page.textContent('#send') === '■', '送出鈕變成停止');
  await page.screenshot({ path: `${OUT}/8-streaming.png` });
  await page.click('#send');
  await page.waitForFunction(() => !document.getElementById('liveRow'));
  const stoppedMeta = await page.$$eval('.meta', (b) => b[b.length - 1].textContent);
  const stoppedText = await page.$$eval('.m.ai .txt', (b) => b[b.length - 1].textContent);
  check(/已停止/.test(stoppedMeta) && /字1/.test(stoppedText) && !/字199/.test(stoppedText), '中途停止會留下已收到的內容', stoppedMeta);
  check(/上下文 [\d,]+ \/ 4,095 tokens/.test(await page.textContent('#ctxInfo')), '顯示上下文用量', await page.textContent('#ctxInfo'));

  // 4c. 思考過程折疊
  await page.evaluate(() => { const s = JSON.parse(localStorage.getItem('mp.settings')); s.per.custom.model = 'reasoner'; localStorage.setItem('mp.settings', JSON.stringify(s)); });
  await page.reload();
  await page.fill('#input', '想一想');
  await page.click('#send');
  await page.waitForFunction(() => !document.getElementById('liveRow') && document.querySelectorAll('details.think').length > 0);
  const det = page.locator('details.think').last();
  check(!(await det.evaluate((d) => d.open)) && /已思考/.test(await det.locator('summary').textContent()), '思考過程預設折疊', await det.locator('summary').textContent());
  await det.locator('summary').click();
  check(await det.evaluate((d) => d.open) && /使用者在打招呼/.test(await det.textContent()), '點開看得到思考內容');
  await page.screenshot({ path: `${OUT}/9-thinking.png` });

  // 4d. 預設頁
  await page.click('section:not([hidden]) [data-go="preset"]'); await page.waitForSelector('#preset:not([hidden])');
  check(await page.inputValue('#presetSelect') === '內建預設', '預設頁顯示內建預設');
  await page.screenshot({ path: `${OUT}/10-preset-params.png`, fullPage: true });
  const tempNum = page.locator('#tabParams .it', { hasText: '溫度' }).locator('input[type=number]');
  await tempNum.fill('0.55'); await tempNum.dispatchEvent('change');
  check(await page.evaluate(() => JSON.parse(localStorage.getItem('mp.presets'))['內建預設'].temperature) === 0.55, '改溫度會存起來');
  check(await page.locator('#tabParams .it.dim', { hasText: 'Top K' }).count() === 1, '目前 API 不支援的參數變灰');
  await page.click('#presetTabs [data-tab=prompts]');
  const names = () => page.$$eval('#promptList .pm .n', (x) => x.map((n) => n.textContent));
  const namesBefore = await names();
  check(namesBefore[0] === "主要提示" && namesBefore.includes("聊天紀錄") && !namesBefore.includes("世界書（前）"), "條目清單", namesBefore.join("、"));
  await page.screenshot({ path: `${OUT}/11-preset-prompts.png`, fullPage: true });
  // 拖曳：把「後置指令」拉到最上面
  const handle = page.locator('#promptList .pm', { hasText: '後置指令' }).locator('.h');
  const hb = await handle.boundingBox();
  const top = await page.locator('#promptList .pm').first().boundingBox();
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await page.mouse.down();
  await page.mouse.move(hb.x + hb.width / 2, top.y + 4, { steps: 8 });
  await page.mouse.up();
  const after = await names();
  check(after[0] === '後置指令', '拖曳排序', after.slice(0, 3).join('、'));
  // 編輯主要提示
  await page.locator('#promptList .pm', { hasText: '主要提示' }).locator('.e').click();
  await page.fill('#promptContent', 'MAIN-EDITED for {{char}}');
  await page.screenshot({ path: `${OUT}/12-prompt-edit.png` });
  await page.click('#promptDone');
  // 關掉「角色個性」
  await page.locator('#promptList .pm', { hasText: '角色個性' }).locator('.tg').click();
  check(await page.locator('#promptList .pm.off', { hasText: '角色個性' }).count() === 1, '條目開關');
  // 新增條目
  await page.click('#addPrompt');
  await page.fill('#promptName', '我的規則');
  await page.fill('#promptContent', 'CUSTOM-RULE');
  await page.click('#promptDone');
  check((await names()).includes('我的規則'), '新增條目');
  // 送出時用到新的提示詞順序
  await page.evaluate(() => fetch('/__log'));
  await page.click('section:not([hidden]) [data-back]'); await page.waitForSelector('#chat:not([hidden])');
  await page.evaluate(() => { const s = JSON.parse(localStorage.getItem('mp.settings')); s.per.custom.model = 'test-model-a'; localStorage.setItem('mp.settings', JSON.stringify(s)); });
  await page.reload();
  await page.fill('#input', '測試提示詞');
  await page.click('#send');
  await page.waitForFunction(() => !document.getElementById('liveRow'));
  const reqs = (await page.evaluate(() => fetch('/__log').then((r) => r.json()))).filter((x) => x.path === '/v1/chat/completions');
  const sentMsgs = reqs[reqs.length - 1].body.messages;
  const sys = sentMsgs.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
  check(/MAIN-EDITED for 小悠/.test(sys) && /CUSTOM-RULE/.test(sys) && !/personality/.test(sys), '送出的提示詞反映編輯／開關／新增');
  check(reqs[reqs.length - 1].body.temperature === 0.55 && reqs[reqs.length - 1].body.stream === true, '送出時帶預設的溫度與串流');
  // 匯出（瀏覽器會下載檔案）、另存、刪除
  await page.click('section:not([hidden]) [data-go="preset"]'); await page.waitForSelector('#preset:not([hidden])');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#presetExport')]);
  const exported = JSON.parse(fs.readFileSync(await dl.path(), 'utf8'));
  check(exported.temperature === 0.55 && exported.prompt_order[0].character_id === 100001 && exported.prompts.some((x) => x.content === 'CUSTOM-RULE'), '匯出成酒館格式', dl.suggestedFilename());
  await page.click('#presetSaveAs');
  await page.fill('#newPresetName', '測試預設');
  await page.click('#nameOk');
  check(await page.inputValue('#presetSelect') === '測試預設', '另存新預設');
  // 匯入檔案
  const stFile = `${OUT}/st-preset.json`;
  fs.writeFileSync(stFile, JSON.stringify({ temperature: 0.9, openai_max_tokens: 777, openai_max_context: 16000, stream_openai: true, prompts: [{ identifier: 'main', name: 'Main Prompt', role: 'system', content: 'IMPORTED' }], prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }] }] }));
  await page.setInputFiles('#presetFile', stFile);
  await page.waitForFunction(() => document.getElementById('presetSelect').value === 'st-preset');
  check(true, '從檔案匯入酒館預設');
  await page.click('#presetTabs [data-tab=params]');
  check(await page.locator('#tabParams .it', { hasText: '最大回覆長度' }).locator('input[type=number]').inputValue() === '777', '匯入後參數顯示正確');
  await page.click('#presetReset');
  check(await page.textContent('#presetReset') === '再按一次刪除', '刪除要按兩次');
  await page.click('#presetReset');
  check(await page.inputValue('#presetSelect') === '內建預設' && !(await page.$$eval('#presetSelect option', (o) => o.map((x) => x.value))).includes('st-preset'), '刪除預設');
  await page.click('section:not([hidden]) [data-back]'); await page.waitForSelector('#chat:not([hidden])');

  // 5. 角色卡、角色目錄、首頁
  await page.click('#chatCardBtn'); await page.waitForSelector('#card:not([hidden])');
  check(await page.textContent('#cardName') === '小悠', '聊天畫面 👤 打開目前角色的卡');
  check(await page.isHidden('#deleteChar'), '默認角色不能刪');
  await page.screenshot({ path: `${OUT}/5-card.png` });
  await page.click('section:not([hidden]) [data-back]'); await page.waitForSelector('#chat:not([hidden])');
  await page.click('#chat [data-go="home"]'); await page.waitForSelector('#home:not([hidden])');
  check(await page.$$eval('#recentList .rc', (x) => x.length) === 1, '首頁最近聊天有一段');
  await page.click('#home [data-go="chars"]'); await page.waitForSelector('#chars:not([hidden])');
  const pngPath = `${OUT}/test-card.png`;
  fs.writeFileSync(pngPath, pngWithCard({ spec: 'chara_card_v2', spec_version: '2.0', data: { name: '測試貓', description: '一隻貓', first_mes: '喵～我是{{char}}', tags: ['貓'] } }));
  await page.setInputFiles('#importFile', pngPath);
  await page.waitForFunction(() => document.querySelectorAll('#charList .rc').length === 2);
  check(true, '角色目錄匯入 PNG 角色卡');
  await page.screenshot({ path: `${OUT}/13-chars.png` });
  await page.click('#charList .rc >> nth=1'); await page.waitForSelector('#chat:not([hidden])');
  const greet = await page.$$eval('.m.ai .bb', (b) => b[0].textContent);
  check(greet === '喵～我是測試貓' && await page.textContent('#chatName') === '測試貓', '點角色開新聊天，開場白是新角色的', greet);
  await page.click('#chat [data-go="home"]'); await page.waitForSelector('#home:not([hidden])');
  const recent = await page.$$eval('#recentList .rc b', (x) => x.map((n) => n.textContent));
  check(recent[0] === '測試貓' && recent[1] === '小悠', '最近聊天照時間排', recent.join(','));
  const strip = await page.$$eval('#charStrip .sc span', (x) => x.map((n) => n.textContent));
  check(strip.join(',') === '測試貓,小悠,新角色', '常聊的角色照最近排', strip.join(','));
  await page.screenshot({ path: `${OUT}/0-home.png` });
  // 點最近聊天回到原本那段
  await page.click('#recentList .rc >> nth=1'); await page.waitForSelector('#chat:not([hidden])');
  check(await page.textContent('#chatName') === '小悠' && await page.$$eval('.m', (x) => x.length) > 3, '點最近聊天回到原本的對話');
  // 開新聊天
  await page.click('#chatCardBtn'); await page.waitForSelector('#card:not([hidden])');
  await page.click('#restartChat'); await page.waitForSelector('#chat:not([hidden])');
  check(await page.$$eval('.m', (x) => x.length) === 1, '開新聊天只有開場白');
  await page.click('#chat [data-go="home"]'); await page.waitForSelector('#home:not([hidden])');
  check(await page.$$eval('#recentList .rc', (x) => x.length) === 3, '舊的聊天還在');
  // 世界書入口
  await page.click('#home [data-go="worldbook"]'); await page.waitForSelector('#worldbook:not([hidden])');
  check(/下一步/.test(await page.textContent('#worldbook')), '世界書入口');
  await page.click('section:not([hidden]) [data-back]'); await page.waitForSelector('#home:not([hidden])');
  // 刪除角色
  await page.click('#home [data-go="chars"]'); await page.waitForSelector('#chars:not([hidden])');
  await page.click('#charList .rc >> nth=1 >> .info'); await page.waitForSelector('#card:not([hidden])');
  check(await page.textContent('#cardName') === '測試貓', 'ⓘ 看角色資料');
  await page.click('#deleteChar');
  await page.click('#deleteChar');
  await page.waitForSelector('#chars:not([hidden])');
  check(await page.$$eval('#charList .rc', (x) => x.length) === 1, '刪除角色（按兩次）');
  await page.goto(`${M}/app/index.html#home`);
  check(await page.$$eval('#recentList .rc', (x) => x.length) === 2, '刪除角色後它的聊天也一起刪掉');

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

  // 7. 舊版資料（單一角色、單一聊天）升級
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('mp.card', JSON.stringify({ name: '舊貓', description: 'd', personality: '', scenario: '', first_mes: '喵', mes_example: '', system_prompt: '', creator_notes: '', tags: [], spec: 'chara_card_v2', imported: true }));
    localStorage.setItem('mp.chat', JSON.stringify({ messages: [{ role: 'assistant', content: '喵', greeting: true, at: 1 }, { role: 'user', content: '舊訊息', at: 2 }] }));
  });
  await page.goto(`${M}/app/index.html`);
  await page.waitForSelector('#home:not([hidden])');
  const mig = await page.$$eval('#recentList .rc', (x) => x.map((n) => n.textContent));
  check(mig.length === 1 && /舊貓/.test(mig[0]) && /舊訊息/.test(mig[0]), '舊版資料搬到新格式', mig.join(' | '));
  check(await page.$$eval('#charStrip .sc span', (x) => x.map((n) => n.textContent).join(',')) === '舊貓,小悠,新角色', '舊角色和默認角色都在');

  check(errors.length === 0, '頁面沒有 JS 錯誤', errors.join(' | '));
  await browser.close();
  srv.kill();
  console.log(fails ? `\n${fails} 項失敗` : '\n全部通過');
  process.exit(fails ? 1 : 0);
})();
