# claude_pixel_mcp：Claude Code 多模型狀態的像素 RPG 介面

開啟 Claude Code 時，同時開一個 RPG Maker 風格的像素辦公室：
- 每個 AI 模型（Opus、Neon、Grok、Sonnet、Hydrogen）是一隻原創生物。
- 你自己是一個獨立角色，用方向鍵走動，走到模型面前就能看到它在做什麼。
- 哪個模型額度用完，那隻生物就變紅。

## 目前狀態（2026-12-08）
M1～M6 已完成；0.2.0 加上雙擊直接開上次的專案、點專案名稱換專案和自動更新。

現在能做的事：
- **額度顏色**：額度快用完時變黃，用完時變紅並倒數重置時間；資料太舊時變灰。
- **即時活動**：靠 Claude Code 的 hook 得知每個模型在工作、等你核准、委派、驗證或閒著；也認得 `agy -p`（Neon、Hydrogen）和 `grok -p`（Grok）。
- **資訊卡**：走到忙碌的角色面前，會用白話說明它在做什麼（不顯示指令），並列出專案、已經跑多久和最近幾件事。
- **桌上的螢幕**：依角色正在用的工具類型發出不同顏色的光。
- **AI 找我**：模型需要你的時候（等你核准、Opus 做完一整件工作、Opus 額度快用完），角色會走到你旁邊說「找你！」，並跳出 Windows 通知、播放音效；點一下通知會把視窗帶到最前面，Opus 做完後頭上會留著「！」等你回覆，把 `find-me-sound.wav`、`find-me-sound.mp3` 或 `find-me-sound.ogg` 放進 `%APPDATA%\claude-pixel-office\` 即可換成自己的通知音效。委派出去的工作（`agy -p`、`grok -p`、子代理）做完時，角色會走過來說「做完了！」，這種不跳通知。走到檔案圖示 `f` 旁按 Enter，可以看紀錄。
- **檔案櫃**：在檔案櫃旁按 Enter，可以瀏覽 `CLAUDE.md`、skills 和 plugin 的 skills（唯讀，不顯示完整路徑）。
- **模型切換**：在終端機旁或按 `M` 開選單，切換主控是 Claude Code 還是 agy 的模型。agy 只列 Opus、Sonnet、Neon、Carbon 的 Medium 和 High；主控換成 Neon 或 Carbon 時，Koru 的額度改看 agy 的 Gemini 額度。選好模型按 Enter 之後，第二步選要接哪個對話：列出這個專案的對話，最新的排最上面（游標預設在這），每一列顯示你在那個對話最後說的一句話（前 20 字）和時間，接著是「開新對話」和其他較舊的對話；Claude Code 最後還有「從 Claude 的對話清單挑…」。對話是從 agy 和 Claude Code 自己存在這台電腦上的檔案讀的（唯讀，不複製、不上傳）。正在用的 Claude Code 對話即使是在別的資料夾開的也會列出，選了會回到它當初開的資料夾接上；接舊對話就不用再讀一次 STATE.md。
- **Opus 額度用完時改用 agy Opus**：Koru 會走過來說「額度用完了，可以改用 agy Opus」。點右下角的通知條、點 Windows 通知，或按 `M`，切換選單都會直接選好 agy Opus，選好對話再按 Enter 才會真的切換。
- **閒置**：沒事做 20 秒後，角色會在座位上打瞌睡，或走到茶水間。有新工作時會回到座位。
- **子代理**：每個子代理都是自己的角色，從門口進來坐客座（滿了就在旁邊等），坐下後桌上的螢幕才會亮。做完後先來跟你說「做完了！」，再從門口離開。
- **多個專案**：同時開好幾個專案時，畫面上方會列出所有專案。有兩個以上的專案在動時，忙碌的角色旁邊會標出它在做哪個專案。只要任一專案的 `.ai/STATE.md` 寫 Grok 額度用完，Grok 就會變紅。畫面上不會出現完整路徑或 STATE.md 的其他內容。
- **換專案**：點畫面上方的專案名稱，選另一個資料夾，App 會重新開啟到那個專案（在那裡開 Claude Code，辦公室也換過去）。按取消或選同一個資料夾則什麼都不變。
- **自動更新**：開啟時（之後每 6 小時）到 GitHub Releases 看有沒有新版本。有的話，右下角出現「有新版本 x.y.z，點這裡更新」，辦公室門口左邊會出現一個發光的「新版本」禮物箱。點通知條、點箱子，或走到箱子旁按 Enter，就會下載、安裝到原本的資料夾並重新開啟，不會問任何資料夾。沒網路時不打擾你；下載失敗時通知條會說原因，再點一次可以重試；按 ✕ 可以關掉通知條（箱子還在）。
- **分工板**：從出生點往上走到牆上的白板，按 Enter 或點它，就能選多模型分工裡每個席位由誰做（階段 1 分析、一般審查、高風險審查、Google 研究、X 研究、大量讀檔），預設的選項後面寫「（推薦）」，每個選項旁邊顯示它那組的每週剩餘額度；額度用完的選項會變灰並寫出恢復時間（仍然可以選）。有三個內建模板（標準分工、只用 Claude、省額度），按 S 可以把目前的選擇存成「自訂 N」。按 Enter 寫入後，辦公室會產生 `~/.claude/rules/pixel-office-workflow.md`，之後開的 Claude Code session 都照它做（已經開著的 session 要請它重讀這個檔）。寫入時可以設期限到 Gemini 或 agy Claude 的每週額度重置：時間到時 Koru 會走過來說「暫行分工到期，點這裡改回標準分工」，點了打開分工板、按一次 Enter 就改回來。最下面的「停用」會刪掉規則檔，之後的 session 回到照 CLAUDE.md 做。某一組的每週額度用完或低於 10% 時，辦公室會記住它的重置時間，時間到了 Prizu（Gemini）或 Koru（Claude）會走過來通知。
- **自動驗證**：verify skill 會實際開起像素視窗、照劇本操作，證明上面這些功能都正常，一共 13 個劇本。
- **Windows 安裝檔**：`npm run dist` 會產出安裝檔，App 名稱是 Pixel Office。安裝後雙擊圖示，第一次選專案資料夾，之後雙擊就直接開上次的專案：在 Windows Terminal 開 Claude Code，同時開像素辦公室。辦公室開著時再雙擊，只會把它帶到最前面。

需求記在 [docs/request.md](docs/request.md)。

## 文件
| 檔案 | 內容 |
|---|---|
| [docs/request.md](docs/request.md) | 原始需求與已確認的需求 |
| [docs/research.md](docs/research.md) | 類似專案、技術事實、四種方案比較、8 項可借鏡的優點（網頁版：[docs/research.html](docs/research.html)） |
| [docs/data-sources.md](docs/data-sources.md) | 每個模型的額度和活動資料怎麼取得，附實測的 JSON 格式 |
| [docs/verification-plan.md](docs/verification-plan.md) | verify skill 的建立時機、app 要先具備的條件、feature map 草稿 |
| [docs/model-workflow.md](docs/model-workflow.md) | 多模型分工、三階段開發流程、額度備援的流程圖，以及分工板怎麼接上這些規則 |
| `.ai/STATE.md` | 交接狀態（不進 git）：任何 CLI（claude、agy、grok）讀了都能接手 |

## 決定之後的流程
1. 在這個資料夾開 Claude Code，說「照流程做」。
2. **分析（Neon）**：讀 `docs/`，寫出 `.ai/plan.md`。verification-plan.md 列的條件要寫進計畫裡。
3. **實作（Opus，poteto-mode）**：先做出第一個能啟動的版本。
4. 輸入 `/pstack:create-verification-skill`，建立 `.claude/skills/verify-pixel-office/` 並實際跑一次。
5. 之後每個功能都用 verify skill 證明完成，再交給 Neon 審查。

## Run it
需要：Windows 10／11、Node.js 26（腳本直接用 `node` 執行 `.ts` 檔；版本寫在 `.node-version`，目前是 26.12.1，附 npm 11.20.0）、Windows Terminal，以及已登入的 Claude Code。agy 和 Grok 只有分工板選到它們時才需要。

```sh
npm install
npm run launch   # 開上次的專案（第一次會問資料夾），在 Windows Terminal 開 Claude Code，同時開像素視窗
npm start        # 只開像素視窗（要先 npm run build）
npm test         # 單元測試
npm run e2e      # 建置後跑 Playwright 端對端測試
```
`npm run launch -- --project <資料夾>` 指定專案資料夾。上次的資料夾記在 Electron userData 的 `launcher.json`，沒給 `--project` 時就開它，只有第一次（或那個資料夾不見了）才會跳出選資料夾的對話框。

## 在 Linux 上開發（Claude Code 雲端）
出門在外時，可以用 Claude Code 的雲端 session 繼續開發。雲端是 Linux，以 root 執行，沒有螢幕；Node 和 npm 的版本照 `.node-version`，和你的 Windows 相同。
- **開 session 時自動準備**：`.claude/hooks/session-start.ts` 會從 nodejs.org 下載 `.node-version` 寫的 Node（核對官方的 SHA-256），用它附的 npm 執行 `npm ci` 裝依賴（不改寫 `package-lock.json`）、先下載 Electron、把這個 repo 的 commit 身分設成 GitHub noreply（隱私掃描只接受這種），並在 root 底下關掉 Chromium 的 sandbox。不在雲端時（例如你的 Windows），它什麼都不做就結束。
- **沒有螢幕**：會開 Electron 的指令前面加 `xvfb-run -a`：
  ```sh
  npm test
  xvfb-run -a npm run e2e
  xvfb-run -a node .claude/skills/verify-pixel-office/scripts/drive.ts app --journey player-move
  ```
- **Linux 驗證不到的**：開 Windows Terminal、Windows 通知、安裝檔和自動更新的安裝。這些靠 CI 的 Windows 機器（含安裝版的端對端測試）和你在家實際使用時確認。Linux 沒有 Consolas 和微軟正黑體，會改用其他字型，字寬可能和 Windows 不同。

## Windows 和 Linux 輪流開發
- 換地方之前先 commit 並 push，到了先 pull。雲端做的修改在 `claude/...` 分支，回家後合併進來再 `npm install`。
- `.ai/STATE.md` 和 `.ai/plan.md` 不進 git，換地方時要另外帶過去（例如貼給雲端的 Claude）。
- 測試在兩個平台都要過。路徑格式只有一個平台成立的測試（例如 `C:\`、反斜線），在另一個平台會標成略過，不算失敗。
- CI（`.github/workflows/ci.yml`）每次 push 都在 Windows 和 Linux 跑單元測試和端對端測試，Windows 另外打包並測安裝版。兩邊都用 `.node-version` 的 Node。
- 你在 Windows 升級 Node 時，把新版本號寫進 `.node-version`，雲端和 CI 就會跟著換，兩邊的 npm 也就一致（`package-lock.json` 不會被另一邊改寫）。

## 安裝版（Windows）
```sh
npm run dist           # 先跑隱私掃描，再產出 release/Pixel-Office-Setup-<版本>.exe、.blockmap 和 latest.yml（不上傳）
npm run pack           # 只產出 release/win-unpacked（不包成安裝檔），測試用
npm run e2e:packaged   # 打包後，對 release/win-unpacked 跑安裝版的端對端測試
npm run privacy-scan   # 只跑發布前的隱私掃描
node scripts/release.ts             # 發布前檢查（dry run，不上傳）
node scripts/release.ts --confirm   # 真的發布到 GitHub Releases
```
- **安裝檔**：裝在你自己的帳號下（不需要管理員），會建立開始功能表和桌面捷徑。第一次雙擊時選專案資料夾，會開 Windows Terminal 跑 `claude`，同時開像素辦公室；之後雙擊就直接開上次的專案。第一次選資料夾時按「取消」就什麼都不開。要換專案，點辦公室上方的專案名稱。
- **更新**：新版本由 App 自己更新（見上面的「自動更新」），會裝回原本的資料夾，hook 的路徑不變。從 0.1.0 升級時，0.1.0 還沒有更新功能，要手動執行一次 0.2.0 的安裝檔：選資料夾那一頁會預填原本的資料夾，保留它直接按下一步即可。更新時遇到問題，看 `%APPDATA%\claude-pixel-office\updater.log`。
- **沒有程式碼簽章**：第一次執行時，Windows SmartScreen 可能顯示「無法辨識的應用程式」，按「其他資訊」→「仍要執行」。自動更新不驗證簽章，改用 `latest.yml` 裡的 sha512 確認下載的檔案完整。
- **發布新版**：先把 `package.json` 的版本號加一，commit 並 push 到 `origin/main`，再執行 `node scripts/release.ts`。它會檢查工作區乾淨、`gh` 登入的帳號就是 `electron-builder.yml` 的 `publish.owner`、版本比 GitHub 上最新的大，接著跑 `npm run dist`（含隱私掃描），最後確認三個檔案都在。檢查都通過後，加 `--confirm` 才會用 `gh release create` 上傳。要用哪個 `gh` 帳號，由呼叫的人用 `GH_CONFIG_DIR` 環境變數指定。
- **隱私掃描**：檢查要發布的檔案裡有沒有你的家目錄路徑、真實 email、金鑰樣式的字串，也檢查 commit 身分是否都是 GitHub 的 noreply 信箱。工作帳號之類不能出現的字，寫在 repo 根目錄的 `.privacy-denylist.txt`（一行一個，已被 gitignore，不會上傳），或設環境變數 `PIXEL_OFFICE_PRIVACY_DENYLIST`（逗號分隔）。全域 git 設定的 email 如果不是 noreply，會自動加進去。

## 接上 Claude Code（hook，手動安裝）
**用安裝版的話**：每次開啟安裝版，都會把設定片段寫到 `%APPDATA%\claude-pixel-office\hook-snippet.json`，裡面填好安裝版 `Pixel Office.exe` 的路徑（以 `--hook` 模式執行，不需要另外裝 Node）。照下面第 2、3 步把它合併進 Claude Code 的設定即可。以下是從原始碼執行時的做法。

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
3. 重新開 Claude Code。之後執行 `npx electron . --doctor` 可以看到 `events` 的行數增加。安裝版沒有 repo，改在 PowerShell 執行 `& "<安裝資料夾>\Pixel Office.exe" --doctor --out doctor.txt`，再打開 `doctor.txt` 看（安裝版是視窗程式，不加 `--out` 時終端機看不到輸出）。

說明：
- 片段掛 9 個事件：SessionStart、PreToolUse、PostToolUse、PermissionRequest、Notification、SubagentStart、SubagentStop、Stop、SessionEnd，全部 `"async": true, "timeout": 5`。
- 片段用 exec 形式（`"command"` 是 node 的路徑，`"args"` 是 hook 腳本的路徑）。Claude Code 會直接執行 node，不經過任何 shell，所以 Windows 有沒有 Git Bash、會不會退回 PowerShell 都一樣能用，路徑裡有空格也不必加引號。
- 事件檔的位置和 app 相同：有設 `PIXEL_OFFICE_DATA_DIR` 就寫到那裡（必須是已存在的資料夾），否則寫到 Electron 的 userData（Windows 是 `%APPDATA%\claude-pixel-office\events.jsonl`）。
- 移動 repo 資料夾或換 node 之後，重新產生片段並替換。安裝版換了安裝資料夾的話，開一次新的安裝版，再用新的 `hook-snippet.json` 替換。
- 解除安裝：從設定檔刪掉這 9 個事件裡指向 `pixel-hook.js`（原始碼版）或 `Pixel Office.exe` 加 `--hook`（安裝版）的項目。移除安裝版之前先刪，否則 Claude Code 每個事件都會找不到程式（不會擋住 Claude Code，但會一直失敗）。用過分工板的話，先在分工板選「停用」，或手動刪掉 `~/.claude/rules/pixel-office-workflow.md`；這個檔案不會隨解除安裝刪掉，留著的話 Claude Code 會繼續照它分工。

## License
- 程式碼：[MIT](LICENSE)。
- 美術（`assets/` 裡的像素圖）：[CC BY 4.0](assets/LICENSE)。
- 通知音效（`assets/sfx/find-me.wav`）：[MIT](LICENSE)，由 `scripts/build-sfx.ts` 用程式合成，沒有錄音素材。
