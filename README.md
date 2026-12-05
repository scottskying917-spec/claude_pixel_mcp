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

## 接上 Claude Code（hook，手動安裝）
像素視窗靠 Claude Code 的 hook 得知各模型在做什麼。hook 是一支很小的 Node 腳本（`dist-electron/hook/pixel-hook.js`）：
- 每個事件把 hook 資料遮罩後（金鑰、prompt、家目錄路徑），附加一行到辦公室的 `events.jsonl`。
- 設成 `async`，Claude Code 不會等它；視窗沒開也不會報錯，事件會在下次開視窗時重播。
- 任何錯誤都安靜地結束，不會干擾 Claude Code。

**本專案絕不自動修改 Claude Code 的設定檔。** 安裝步驟：
1. 產生設定片段（會先 build，片段裡填好這台電腦上 node 和 hook 腳本的絕對路徑）：
   ```sh
   npm run -s hook-snippet
   ```
2. 把輸出的 `"hooks"` 內容合併到 `~/.claude/settings.json`（全域）或專案的 `.claude/settings.json`。原本就有 `hooks` 時，把各事件的陣列合併，不要整段覆蓋。
3. 重新開 Claude Code。之後執行 `npx electron . --doctor` 可以看到 `events` 的行數增加。

說明：
- 片段掛 9 個事件：SessionStart、PreToolUse、PostToolUse、PermissionRequest、Notification、SubagentStart、SubagentStop、Stop、SessionEnd，全部 `"async": true, "timeout": 5`。
- 片段用 exec 形式（`"command"` 是 node 的路徑，`"args"` 是 hook 腳本的路徑）。Claude Code 會直接執行 node，不經過任何 shell，所以 Windows 有沒有 Git Bash、會不會退回 PowerShell 都一樣能用，路徑裡有空格也不必加引號。
- 事件檔的位置和 app 相同：有設 `PIXEL_OFFICE_DATA_DIR` 就寫到那裡（必須是已存在的資料夾），否則寫到 Electron 的 userData（Windows 是 `%APPDATA%\claude-pixel-office\events.jsonl`）。
- 移動 repo 資料夾或換 node 之後，重新產生片段並替換。
- 解除安裝：從設定檔刪掉這 9 個事件裡指向 `pixel-hook.js` 的項目。

## License
- 程式碼：[MIT](LICENSE)。
- 美術（`assets/` 裡的像素圖）：[CC BY 4.0](assets/LICENSE)。
