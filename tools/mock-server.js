// 測試用假伺服器：模擬各家 API 的回應格式，並提供 App 介面（/app/）。
// 用法：node tools/mock-server.js [port]
const http = require('http');
const fs = require('fs');
const path = require('path');

const WWW = path.join(__dirname, '..', 'android-app', 'app', 'src', 'main', 'assets', 'www');
const port = Number(process.argv[2] || 8787);
const hordeJobs = {};
const log = [];

// 串流：每 40ms 送一段
function streamOut(res, chunks, format = 'sse') {
  res.writeHead(200, {
    'Content-Type': format === 'sse' ? 'text/event-stream' : 'application/x-ndjson',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': '*',
  });
  let i = 0;
  const timer = setInterval(() => {
    if (res.destroyed) { clearInterval(timer); return; }
    if (i >= chunks.length) {
      clearInterval(timer);
      if (format === 'sse') res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    const c = chunks[i++];
    res.write(format === 'sse' ? `data: ${JSON.stringify(c)}\n\n` : JSON.stringify(c) + '\n');
  }, 40);
}
const PIECES = ['聽得到', '！連線', '正常', '～'];
const THOUGHTS = ['使用者在', '打招呼，', '簡短回應。'];

function send(res, status, obj, type = 'application/json') {
  res.writeHead(status, {
    'Content-Type': type,
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  });
  res.end(typeof obj === 'string' || Buffer.isBuffer(obj) ? obj : JSON.stringify(obj));
}

const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    if (req.method === 'OPTIONS') return send(res, 204, '');
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch { /* ignore */ }
    log.push({ method: req.method, path: p, headers: req.headers, body });

    if (p === '/__log') return send(res, 200, log.splice(0));
    if (p.startsWith('/app/')) {
      const f = path.join(WWW, p.slice(5) || 'index.html');
      if (!f.startsWith(WWW) || !fs.existsSync(f)) return send(res, 404, 'not found', 'text/plain');
      const ext = path.extname(f);
      const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
      return send(res, 200, fs.readFileSync(f), types[ext] || 'application/octet-stream');
    }

    const auth = req.headers.authorization || req.headers['x-api-key'] || req.headers['x-goog-api-key'] || req.headers['api-key'] || url.searchParams.get('key') || '';
    if (/bad/.test(auth)) return send(res, 401, { error: { message: 'Incorrect API key provided' } });
    if (body.model === 'missing-model') return send(res, 404, { error: { message: 'The model `missing-model` does not exist' } });

    if (p === '/api/v2/status/models') return send(res, 200, [{ name: 'small', count: 1 }, { name: 'big', count: 9 }]);
    if (p === '/info') return send(res, 200, { model_id: 'hf/test-model' });
    // OpenAI 相容（聊天）
    if (p.endsWith('/chat/completions') && body.stream) {
      const r = body.model === 'reasoner' ? THOUGHTS.map((t) => ({ choices: [{ delta: { reasoning_content: t } }] })) : [];
      const t = PIECES.map((x) => ({ model: body.model, choices: [{ delta: { content: x } }] }));
      const n = body.model === 'slow' ? Array.from({ length: 200 }, (_, i) => ({ choices: [{ delta: { content: `字${i}` } }] })) : [];
      return streamOut(res, [...r, ...t, ...n, { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { completion_tokens: 9 } }]);
    }
    if (p.endsWith('/chat/completions') && body.model === 'reasoner') {
      return send(res, 200, { model: 'reasoner', choices: [{ message: { content: '想好了～', reasoning_content: '先想一想' }, finish_reason: 'stop' }], usage: { completion_tokens: 5 } });
    }
    if (p.endsWith('/chat/completions') && body.model === 'thinktag') {
      return send(res, 200, { model: 'thinktag', choices: [{ message: { content: '<think>內心戲</think>\n回答在這' }, finish_reason: 'stop' }] });
    }
    if (p.endsWith('/chat/completions')) {
      if (body.model === 'thinker') return send(res, 200, { model: 'thinker', choices: [{ message: { content: '' }, finish_reason: 'length' }], usage: { completion_tokens: 30 } });
      return send(res, 200, { model: body.model || 'azure-deploy', choices: [{ message: { role: 'assistant', content: '聽得到！連線正常～' }, finish_reason: 'stop' }], usage: { completion_tokens: 9 } });
    }
    if (p === '/v1/messages' && body.stream) {
      return streamOut(res, [
        { type: 'message_start', message: { model: body.model } },
        ...(body.thinking ? THOUGHTS.map((t) => ({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: t } })) : []),
        ...PIECES.map((t) => ({ type: 'content_block_delta', delta: { type: 'text_delta', text: t } })),
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 7 } },
      ]);
    }
    if (p === '/v1/messages') {
      if (body.messages[0].role !== 'user') return send(res, 400, { error: { message: 'first message must use the "user" role' } });
      return send(res, 200, { model: body.model, content: [{ type: 'text', text: 'Claude 收到～' }], usage: { output_tokens: 6 }, stop_reason: 'end_turn' });
    }
    if (p.includes(':streamGenerateContent')) {
      return streamOut(res, [
        { candidates: [{ content: { parts: [{ text: '想一下', thought: true }] } }] },
        ...PIECES.map((t) => ({ candidates: [{ content: { parts: [{ text: t }] } }] })),
        { candidates: [{ content: { parts: [] }, finishReason: 'STOP' }], usageMetadata: { candidatesTokenCount: 6 } },
      ]);
    }
    if (p.includes(':generateContent')) {
      return send(res, 200, { modelVersion: p.split('/models/')[1].split(':')[0], candidates: [{ content: { parts: [{ text: '想一下', thought: true }, { text: 'Gemini 在～' }] }, finishReason: 'STOP' }], usageMetadata: { candidatesTokenCount: 5 } });
    }
    if (p === '/v1beta/models') return send(res, 200, { models: [{ name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] }, { name: 'models/embedding-001', supportedGenerationMethods: ['embedContent'] }] });
    if (p.endsWith('/v1/models') || p.endsWith('/models') || p.endsWith('/v1/model/list')) {
      return send(res, 200, { data: ['test-model-a', 'test-model-b', ...Array.from({ length: 28 }, (_, i) => `gemini-${i + 1}-flash`)].map((id) => ({ id })) });
    }
    // 文字補全
    if (p.endsWith('/v1/completions') && body.stream) return streamOut(res, [' 文字', '補全', ' OK', '\nUser: 切掉'].map((t) => ({ choices: [{ text: t }] })));
    if (p === '/completion' && body.stream) return streamOut(res, [' llama', '.cpp', ' OK'].map((t) => ({ content: t })));
    if (p === '/api/generate' && body.stream) return streamOut(res, [{ response: ' Ollama' }, { response: ' OK' }, { done: true, eval_count: 3, done_reason: 'stop' }], 'ndjson');
    if (p.endsWith('/v1/completions')) return send(res, 200, { model: body.model || 'local', choices: [{ text: ' 文字補全 OK\nUser: 這行應該被切掉', finish_reason: 'stop' }], usage: { completion_tokens: 4 } });
    if (p === '/completion') return send(res, 200, { content: ' llama.cpp OK', tokens_predicted: 3, model: 'gguf' });
    if (p === '/api/generate') return send(res, 200, { model: body.model, response: ' Ollama OK', eval_count: 3, done_reason: 'stop' });
    if (p === '/api/tags') return send(res, 200, { models: [{ name: 'llama3:8b' }] });
    if (p === '/api/v1/generate') return send(res, 200, { results: [{ text: ' Kobold OK' }] });
    if (p === '/api/v1/model') return send(res, 200, { result: 'koboldai/test' });
    if (p === '/ai/generate') return send(res, 200, { output: ' NovelAI OK' });
    // AI Horde
    if (p === '/api/v2/generate/text/async') { const id = 'job' + Date.now(); hordeJobs[id] = 0; return send(res, 202, { id }); }
    if (p.startsWith('/api/v2/generate/text/status/')) {
      const id = p.split('/').pop();
      hordeJobs[id] = (hordeJobs[id] || 0) + 1;
      if (hordeJobs[id] < 2) return send(res, 200, { done: false, is_possible: true, queue_position: 3, wait_time: 6 });
      return send(res, 200, { done: true, generations: [{ text: ' Horde OK', model: 'horde/model' }] });
    }
    if (p === '/api/v2/status/models') return send(res, 200, [{ name: 'small', count: 1 }, { name: 'big', count: 9 }]);
    send(res, 404, { error: 'no route ' + p });
  });
});
server.listen(port, '127.0.0.1', () => console.log('mock on ' + port));
