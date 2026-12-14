# 交接筆記

## 結構
- `android-app/`：Android 專案（Java，沒有額外函式庫）。
  - `MainActivity.java`：WebView 外殼、檔案選擇、返回鍵。
  - `NativeBridge.java`：`request()`／`requestStream()`（邊收邊用 `__nativeChunk` 丟回網頁，`cancel()` 停止）用 HttpURLConnection 發請求（不受 CORS 限制、可連 http 區網後端）；`getSecret/setSecret` 用 Android Keystore AES-GCM 加密存金鑰。
  - `assets/www/`：介面全部在這裡。
    - `providers.js`：來源清單，對齊酒館 `src/constants.js` 的 `CHAT_COMPLETION_SOURCES`、`TEXTGEN_TYPES`，加上 NovelAI、AI Horde、KoboldAI Classic。
    - `preset.js`：預設資料（欄位名稱對齊酒館聊天補全預設），酒館預設匯入／匯出（聊天補全與文字補全兩種）。
    - `prompt.js`：照提示詞條目組訊息、依最大上下文裁掉最舊的聊天紀錄（token 用字數粗估）、`<think>` 拆分。
    - `api.js`：HTTP（一般＋串流）、各格式的請求與串流解析（openai / claude / gemini / vertex / azure / tc / llamacpp / ollama / kobold / novelai / horde）、思考強度換算、模型清單、錯誤訊息。
    - `card.js`：默認角色卡、酒館卡匯入（PNG tEXt `chara`/`ccv3`、JSON，V1/V2/V3）。
    - `app.js`：狀態（多角色 `mp.chars`、多聊天 `mp.chats`、目前聊天 `mp.currentChat`，含 0.2 以前單一角色資料的搬移）、導覽、聊天畫面；`home.js` 首頁與角色目錄；`settings.js` API 設定；`presetpage.js` 預設頁；`cardpage.js` 角色卡頁。資料存在 localStorage（`mp.*`）。
- `tools/mock-server.js`：假伺服器，模擬各家 API 回應。
- `tools/test-app.js`：Playwright 自動測試＋截圖：`node tools/test-app.js /tmp/shots`。

## 建置與發佈
- 推上任何分支（改到 `android-app/`）就由 GitHub Actions 打包。
- main → Release `android-vX.Y.Z`；其他分支 → 預先發佈 `android-vX.Y.Z-test`。
- 版本號在 `android-app/app/build.gradle`（versionCode、versionName），更新說明寫在 `android-app/CHANGELOG.md`。
- 簽章用 `android-app/app/test.keystore`（密碼 miniphone）。這是測試用金鑰，因為 repo 是公開的，正式版前應改成 GitHub Secrets 裡的金鑰。

## 已知限制
- token 數是粗估（中日韓字 1 字約 1 token、其他約 3.6 字元 1 token），不是真正的 tokenizer。
- 思考強度：Claude 換算成 thinking budget（1024～16000），Gemini 換算成 thinkingBudget，OpenAI 相容送 reasoning_effort，OpenRouter 送 reasoning.effort。
- 世界書、使用者人設的提示詞條目保留在資料裡但先不顯示。
- 思考型模型（OpenAI o 系列、Gemini 2.5 Pro 等）在 30 tokens 下可能回空白，App 會提示調高長度。
- NovelAI 的模型名稱、Pollinations、DreamGen 等少數來源只照酒館原始碼對過，沒有實際連線測試。
