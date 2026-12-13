// 連線來源清單：對齊 SillyTavern（酒館）的「聊天補全／文字補全／其他」三類。
// 網址與路徑參考酒館原始碼 src/endpoints/backends/*.js、src/constants.js。
//
// kind 決定送出格式：
//   openai   OpenAI 相容 /chat/completions
//   claude   Anthropic Messages API
//   gemini   Google AI Studio generateContent
//   vertex   Vertex AI（快速模式，API 金鑰）generateContent
//   azure    Azure OpenAI（deployment）
//   tc       文字補全 OpenAI 相容 /v1/completions
//   llamacpp llama.cpp /completion
//   ollama   Ollama /api/generate
//   kobold   KoboldAI Classic /api/v1/generate
//   novelai  NovelAI /ai/generate
//   horde    AI Horde 非同步佇列

/* eslint-disable no-unused-vars */
const PROVIDER_GROUPS = [
  {
    id: 'chat', label: '聊天補全', providers: [
      { id: 'openai', name: 'OpenAI', kind: 'openai', url: 'https://api.openai.com/v1', key: true, tokenParam: 'max_completion_tokens' },
      { id: 'claude', name: 'Claude', kind: 'claude', url: 'https://api.anthropic.com/v1', key: true },
      { id: 'makersuite', name: 'Google AI Studio', kind: 'gemini', url: 'https://generativelanguage.googleapis.com', key: true },
      { id: 'vertexai', name: 'Vertex AI（快速模式）', kind: 'vertex', url: 'https://aiplatform.googleapis.com', key: true, noModelList: true,
        models: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'] },
      { id: 'openrouter', name: 'OpenRouter', kind: 'openai', url: 'https://openrouter.ai/api/v1', key: true },
      { id: 'deepseek', name: 'DeepSeek', kind: 'openai', url: 'https://api.deepseek.com', key: true },
      { id: 'mistralai', name: 'Mistral', kind: 'openai', url: 'https://api.mistral.ai/v1', key: true },
      { id: 'cohere', name: 'Cohere', kind: 'openai', url: 'https://api.cohere.ai/compatibility/v1', key: true },
      { id: 'groq', name: 'Groq', kind: 'openai', url: 'https://api.groq.com/openai/v1', key: true },
      { id: 'xai', name: 'xAI', kind: 'openai', url: 'https://api.x.ai/v1', key: true },
      { id: 'perplexity', name: 'Perplexity', kind: 'openai', url: 'https://api.perplexity.ai', key: true, noModelList: true,
        models: ['sonar', 'sonar-pro', 'sonar-reasoning'] },
      { id: 'ai21', name: 'AI21', kind: 'openai', url: 'https://api.ai21.com/studio/v1', key: true },
      { id: 'fireworks', name: 'Fireworks', kind: 'openai', url: 'https://api.fireworks.ai/inference/v1', key: true },
      { id: 'nanogpt', name: 'NanoGPT', kind: 'openai', url: 'https://nano-gpt.com/api/v1', key: true },
      { id: 'chutes', name: 'Chutes', kind: 'openai', url: 'https://llm.chutes.ai/v1', key: true },
      { id: 'electronhub', name: 'Electron Hub', kind: 'openai', url: 'https://api.electronhub.ai/v1', key: true },
      { id: 'aimlapi', name: 'AI/ML API', kind: 'openai', url: 'https://api.aimlapi.com/v1', key: true },
      { id: 'pollinations', name: 'Pollinations', kind: 'openai', url: 'https://text.pollinations.ai/v1', key: false },
      { id: 'moonshot', name: 'Moonshot', kind: 'openai', url: 'https://api.moonshot.ai/v1', key: true },
      { id: 'cometapi', name: 'CometAPI', kind: 'openai', url: 'https://api.cometapi.com/v1', key: true },
      { id: 'zai', name: 'Z.AI（智譜）', kind: 'openai', url: 'https://api.z.ai/api/paas/v4', key: true },
      { id: 'siliconflow', name: 'SiliconFlow', kind: 'openai', url: 'https://api.siliconflow.com/v1', key: true },
      { id: 'minimax', name: 'MiniMax', kind: 'openai', url: 'https://api.minimax.io/v1', key: true },
      { id: 'workers_ai', name: 'Cloudflare Workers AI', kind: 'openai', url: 'https://api.cloudflare.com/client/v4/accounts/你的帳號ID/ai/v1', key: true },
      { id: 'azure_openai', name: 'Azure OpenAI', kind: 'azure', url: 'https://你的資源名稱.openai.azure.com', key: true, noModelList: true,
        modelHint: '填部署名稱（deployment）' },
      { id: 'custom', name: '自訂（OpenAI 相容）', kind: 'openai', url: '', key: 'optional' },
    ],
  },
  {
    id: 'text', label: '文字補全', providers: [
      { id: 'koboldcpp', name: 'KoboldCpp', kind: 'tc', url: 'http://127.0.0.1:5001', key: 'optional' },
      { id: 'llamacpp', name: 'llama.cpp', kind: 'llamacpp', url: 'http://127.0.0.1:8080', key: 'optional' },
      { id: 'ollama', name: 'Ollama', kind: 'ollama', url: 'http://127.0.0.1:11434', key: false },
      { id: 'ooba', name: 'Text Gen WebUI（Oobabooga）', kind: 'tc', url: 'http://127.0.0.1:5000', key: 'optional' },
      { id: 'tabby', name: 'TabbyAPI', kind: 'tc', url: 'http://127.0.0.1:5000', key: true, modelsPath: '/v1/model/list' },
      { id: 'vllm', name: 'vLLM', kind: 'tc', url: 'http://127.0.0.1:8000', key: 'optional' },
      { id: 'aphrodite', name: 'Aphrodite', kind: 'tc', url: 'http://127.0.0.1:2242', key: 'optional' },
      { id: 'openrouter_tc', name: 'OpenRouter', kind: 'tc', url: 'https://openrouter.ai/api', key: true },
      { id: 'featherless', name: 'Featherless', kind: 'tc', url: 'https://api.featherless.ai', key: true },
      { id: 'togetherai', name: 'TogetherAI', kind: 'tc', url: 'https://api.together.xyz', key: true },
      { id: 'mancer', name: 'Mancer', kind: 'tc', url: 'https://neuro.mancer.tech', key: true, prefix: '/oai' },
      { id: 'infermaticai', name: 'InfermaticAI', kind: 'tc', url: 'https://api.totalgpt.ai', key: true },
      { id: 'dreamgen', name: 'DreamGen', kind: 'tc', url: 'https://dreamgen.com', key: true, prefix: '/api/openai' },
      { id: 'huggingface', name: 'HuggingFace 推論端點', kind: 'tc', url: '', key: true },
      { id: 'generic', name: '通用（OpenAI 相容）', kind: 'tc', url: '', key: 'optional' },
    ],
  },
  {
    id: 'other', label: '其他', providers: [
      { id: 'novelai', name: 'NovelAI', kind: 'novelai', url: 'https://text.novelai.net', key: true, noModelList: true,
        models: ['llama-3-erato-v1', 'kayra-v1'] },
      { id: 'horde', name: 'AI Horde', kind: 'horde', url: 'https://aihorde.net/api', key: 'optional',
        keyHint: '可留空（匿名，排隊較久）' },
      { id: 'kobold', name: 'KoboldAI Classic', kind: 'kobold', url: 'http://127.0.0.1:5000', key: false },
    ],
  },
];

const PROVIDERS = {};
for (const g of PROVIDER_GROUPS) for (const p of g.providers) PROVIDERS[p.id] = { ...p, group: g.id };
