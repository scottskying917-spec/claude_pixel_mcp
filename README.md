# claude_pixel_mcp：Claude Code 多模型狀態的像素 RPG 介面

開啟 Claude Code 時，同時開一個 RPG Maker 風格的像素辦公室：
- 每個 AI 模型（Opus、Neon、Grok、Sonnet、Hydrogen）是一隻原創生物。
- 你自己是一個獨立角色，用方向鍵走動，走到模型面前就能看到它在做什麼。
- 哪個模型額度用完，那隻生物就變紅。

## 目前狀態（2026-12-04）
**四項決定已完成：A 架構、原創生物（Neon 設計）、公開到 GitHub、5 個模型角色。** 新需求記在 [docs/request.md](docs/request.md) 的最後一節。
目前在等使用者確認實作前的疑慮，**尚未實作**。

## 文件
| 檔案 | 內容 |
|---|---|
| [docs/request.md](docs/request.md) | 原始需求與已確認的需求 |
| [docs/research.md](docs/research.md) | 類似專案、技術事實、四種方案比較、8 項可借鏡的優點（網頁版：[docs/research.html](docs/research.html)） |
| [docs/data-sources.md](docs/data-sources.md) | 每個模型的額度和活動資料怎麼取得，附實測的 JSON 格式 |
| [docs/verification-plan.md](docs/verification-plan.md) | verify skill 的建立時機、app 要先具備的條件、feature map 草稿 |
| `.ai/STATE.md` | 交接狀態（不進 git）：任何 CLI（claude、agy、grok）讀了都能接手 |

## 決定之後的流程
1. 在這個資料夾開 Claude Code，說「照流程做」。
2. **分析（Neon）**：讀 `docs/`，寫出 `.ai/plan.md`。verification-plan.md 列的條件要寫進計畫裡。
3. **實作（Opus，poteto-mode）**：先做出第一個能啟動的版本。
4. 輸入 `/pstack:create-verification-skill`，建立 `.claude/skills/verify-pixel-office/` 並實際跑一次。
5. 之後每個功能都用 verify skill 證明完成，再交給 Neon 審查。

## Run it
```sh
npm install
npm run launch   # 選專案資料夾，在 Windows Terminal 開 Claude Code，同時開像素視窗
npm start        # 只開像素視窗（要先 npm run build）
npm test         # 單元測試
npm run e2e      # 建置後跑 Playwright 端對端測試
```
`npm run launch -- --project <資料夾>` 可以跳過選資料夾的對話框。上次選的資料夾記在 Electron userData 的 `launcher.json`。

## License
- 程式碼：[MIT](LICENSE)。
- 美術（`assets/` 裡的像素圖）：[CC BY 4.0](assets/LICENSE)。
