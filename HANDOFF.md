# 交接筆記

## 結構
- `android-app/`：Android 專案（Java，沒有額外函式庫）。
  - `MainActivity.java`：WebView 外殼、檔案選擇、返回鍵。
  - `NativeBridge.java`：`request()` 用 HttpURLConnection 發請求（不受 CORS 限制、可連 http 區網後端）；`getSecret/setSecret` 用 Android Keystore AES-GCM 加密存金鑰。
  - `assets/www/`：介面全部在這裡。
    - `providers.js`：來源清單，對齊酒館 `src/constants.js` 的 `CHAT_COMPLETION_SOURCES`、`TEXTGEN_TYPES`，加上 NovelAI、AI Horde、KoboldAI Classic。
    - `api.js`：各格式的請求（openai / claude / gemini / vertex / azure / tc / llamacpp / ollama / kobold / novelai / horde）、模型清單、錯誤訊息。
    - `card.js`：默認角色卡、酒館卡匯入（PNG tEXt `chara`/`ccv3`、JSON，V1/V2/V3）。
    - `app.js`：三個畫面（#chat、#settings、#card）。資料存在 localStorage（`mp.*`）。
- `tools/mock-server.js`：假伺服器，模擬各家 API 回應。
- `tools/test-app.js`：Playwright 自動測試＋截圖：`node tools/test-app.js /tmp/shots`。

## 建置與發佈
- 推上任何分支（改到 `android-app/`）就由 GitHub Actions 打包。
- main → Release `android-vX.Y.Z`；其他分支 → 預先發佈 `android-vX.Y.Z-test`。
- 版本號在 `android-app/app/build.gradle`（versionCode、versionName），更新說明寫在 `android-app/CHANGELOG.md`。
- 簽章用 `android-app/app/test.keystore`（密碼 miniphone）。這是測試用金鑰，因為 repo 是公開的，正式版前應改成 GitHub Secrets 裡的金鑰。

## 已知限制
- 回覆不是串流（一次回完整段）。
- 思考型模型（OpenAI o 系列、Gemini 2.5 Pro 等）在 30 tokens 下可能回空白，App 會提示調高長度。
- NovelAI 的模型名稱、Pollinations、DreamGen 等少數來源只照酒館原始碼對過，沒有實際連線測試。
