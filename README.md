# claude_pixel_mcp：Claude Code 多模型狀態的像素 RPG 介面

開啟 Claude Code 時，同時開一個 RPG Maker 風格的像素辦公室：
- 每個 AI 模型（Opus、Neon、Grok、Sonnet、Hydrogen）是一隻原創生物。
- 你自己是一個獨立角色，用方向鍵走動，走到模型面前就能看到它在做什麼。
- 哪個模型額度用完，那隻生物就變紅。

## 目前狀態（2026-12-07）
M1～M5 已完成。

現在能做的事：
- **額度顏色**：額度快用完時變黃，用完時變紅並倒數重置時間；資料太舊時變灰。
- **即時活動**：靠 Claude Code 的 hook 得知每個模型在工作、等你核准、委派、驗證或閒著；也認得 `agy -p`（Neon、Hydrogen）和 `grok -p`（Grok）。
- **資訊卡**：走到忙碌的角色面前，會用白話說明它在做什麼（不顯示指令），並列出專案、已經跑多久和最近幾件事。
- **桌上的螢幕**：依角色正在用的工具類型發出不同顏色的光。
- **AI 找我**：模型需要你的時候（等你核准、Opus 做完一整件工作、Opus 額度快用完），角色會走到你旁邊說「找你！」，並跳出 Windows 通知、播放音效；點一下通知會把視窗帶到最前面，Opus 做完後頭上會留著「！」等你回覆，把 `find-me-sound.wav`、`find-me-sound.mp3` 或 `find-me-sound.ogg` 放進 `%APPDATA%\claude-pixel-office\` 即可換成自己的通知音效。委派出去的工作（`agy -p`、`grok -p`、子代理）做完時，角色會走過來說「做完了！」，這種不跳通知。走到檔案圖示 `f` 旁按 Enter，可以看紀錄。
- **檔案櫃**：在檔案櫃旁按 Enter，可以瀏覽 `CLAUDE.md`、skills 和 plugin 的 skills（唯讀，不顯示完整路徑）。
- **模型切換**：在終端機旁或按 `M` 開選單，切換主控是 Claude Code 還是 agy 的模型。
- **Opus 額度用完時改用 agy Opus**：Koru 會走過來說「額度用完了，可以改用 agy Opus」。點右下角的通知條、點 Windows 通知，或按 `M`，切換選單都會直接選好 agy Opus，按 Enter 才會真的切換。
- **閒置**：沒事做 20 秒後，角色會在座位上打瞌睡，或走到茶水間。有新工作時會回到座位。
- **子代理**：每個子代理都是自己的角色，從門口進來坐客座（滿了就在旁邊等），坐下後桌上的螢幕才會亮。做完後先來跟你說「做完了！」，再從門口離開。
- **多個專案**：同時開好幾個專案時，畫面上方會列出所有專案。有兩個以上的專案在動時，忙碌的角色旁邊會標出它在做哪個專案。只要任一專案的 `.ai/STATE.md` 寫 Grok 額度用完，Grok 就會變紅。畫面上不會出現完整路徑或 STATE.md 的其他內容。
- **自動驗證**：verify skill 會實際開起像素視窗、照劇本操作，證明上面這些功能都正常，一共 11 個劇本。

需求記在 [docs/request.md](docs/request.md)。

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
