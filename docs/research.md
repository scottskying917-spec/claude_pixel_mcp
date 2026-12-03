# 像素 RPG 多模型狀態介面：研究紀錄（2026-12-03）

來源：Neon（Google 搜尋，conversation 73c1eef2… 專案調查、e4ec1443… 技術）、Grok（X 搜尋，session 01a23c26…）、
Opus 自行驗證（GitHub API、Claude Code mod API 型別檔 2.1.335、`agy usage`、`grok usage`）。
標記：✅ 已驗證　⚠️ 未驗證或有出入　📣 社群訊號（X 貼文，非事實）

## 一、類似專案（依相關度）

| 專案 | 形式 | 狀態來源 | 星數 / 授權（✅ GitHub API） | 值得借鏡 |
|---|---|---|---|---|
| [Pixel Agents](https://github.com/pixel-agents-hq/pixel-agents) | VS Code 擴充 + `npx pixel-agents` 網頁（內嵌終端機、手機可看） | hooks 為主，JSONL transcript 備援；額度條靠包裝 statusLine | 10,525 / MIT，美術 MetroCity（CC0） | 打字／閱讀動畫、權限等待泡泡＋提示音、子代理出場特效、額度條、每個角色的 context 血條、辦公室編輯器、角色衣櫃、外部資產包。支援 Windows。只支援 Claude Code |
| [pixtuoid](https://github.com/pixtuoid/pixtuoid) | Rust 終端機 TUI + 浮動視窗 | 非阻塞 hooks + JSONL | 596 / MIT | **螢幕發光顏色代表工具**（藍＝編輯、橘＝Bash、青＝讀檔）；閒置時去茶水間或打瞌睡；`?` 泡泡；日夜和天氣。Windows Terminal 只能退回半格字元畫面 |
| [claude-office](https://github.com/paulrobello/claude-office) | Next.js + PixiJS + FastAPI | hooks → HTTP | 634 / MIT | 老闆分派工作給員工；10 種白板（TODO、工具圓餅圖、時間軸）；**context 垃圾桶**（壓縮時老闆把它踩扁）；內建產生 sprite 的 skill |
| [Claude-Office (W17ant)](https://github.com/W17ant/Claude-Office) | 網頁，等角視角 | hooks → WebSocket | 434 / MIT | 多樓層、說話泡泡 |
| [pixel-office (einfachstarten)](https://github.com/einfachstarten/pixel-office) | Node + **Phaser** JRPG 風 | shell hooks | 1 / MIT | 子代理**從門口走進來找空位**、做完離開；泡泡顯示工具內容（`Read package.json`） |
| [Star-Office-UI](https://github.com/ringhyacinth/Star-Office-UI) | Python + 網頁 + 桌面寵物 | 共用 `state.json` | 7,602 / 程式 MIT、**美術禁止商用** | 6 種狀態對應辦公室區域（含 error 區）；自動產生「昨日工作備忘」 |
| [Claw-Empire](https://github.com/GreenSheep01201/claw-empire) | 網頁 + Docker | 直接管理 CLI 程序 | 1,468 / Apache-2.0（Neon 寫 713，⚠️ 已更正） | 多 CLI 支援最廣（含 Antigravity）；Kanban；當機時容易留下卡在「工作中」的殭屍狀態（要避免） |
| [Outworked](https://github.com/outworked/outworked) | Electron（macOS 為主） | 直接啟動 Claude Code | 395 / GPL-3.0 | 可替換的資產包架構；權限審核面板 |
| [clawdagotchi](https://github.com/cpenned/clawdagotchi) | macOS 浮動小工具 | hooks → localhost:7777 | 9 / Apache-2.0 | **直接在小工具上按 Allow/Deny** |
| [claudemon](https://github.com/zamarrowski/claudemon)、[claude-pokemon-mod](https://github.com/dgokcin/claude-pokemon-mod) | 終端機寵物；後者是 **Claude Code mod**（對話框上方的 band） | hooks / mod | 65 / MIT；38 / 無授權 | 證明 mod 可以在 CLI 內畫像素角色。都使用寶可夢官方圖（有版權風險） |
| [AI Town](https://github.com/a16z-infra/ai-town)、Smallville | PixiJS / Phaser 小鎮 | LLM 驅動 | 10,892 / MIT | **玩家角色可以走進場景、點角色看記憶**（最接近「走過去看他在做什麼」） |

📣 X 上的其他同類作品（只有貼文，沒有查證 repo）：
- **Roster**：Mac 選單列辦公室，多種 CLI 各有一張桌子，做完會走向你（[貼文](https://x.com/ln_dev7/status/2087607297228890487)）
- **Smolcorp**：多 CLI 含 Grok（[貼文](https://x.com/DeSauzze/status/2115648109736841625)）
- **sencanon 的 PixelAgents fork**：區分「確定」和「推測」的狀態，閒置的角色到休息室睡覺，可以用手機在區網看（[貼文](https://x.com/sencanon/status/2124056504781217829)）
- **claude-pixel-office**：用電池圖示表示 5 小時額度，快用完時會打哈欠（[貼文](https://x.com/yigityildiz_0/status/2128172345454100967)）
- **Cubicle**：閒置的角色去打球（[貼文](https://x.com/gxfc226/status/2128379455559066045)）
- **agent-pets**（[貼文](https://x.com/makizuto/status/2127437479364202602)）

📣 社群反應：
- 大家喜歡的是「一眼看懂狀態」：等你核准時有泡泡和提示音、閒置時有動作、完全不花 token。
- 最常見的抱怨是「只支援 Claude Code」。
- 也有人認為這只是可愛的皮，沒有提升生產力。

**市場空缺**：沒有任何現成作品同時做到這四點，也就是這次需求的獨特之處：
1. 認得 agy、grok 這種由 Bash 叫起來的外部模型
2. 玩家可以操控角色、走過去查看
3. 額度用完時角色變紅
4. 以 Windows 為主

## 二、技術事實

### 資料來源
| 項目 | 結論 | 驗證 |
|---|---|---|
| Opus 在做什麼 | hooks：PreToolUse/PostToolUse、SubagentStart/Stop、Stop、Notification、PermissionRequest… 可以設 `"async": true` 不阻塞 | Neon（官方文件）；Pixel Agents README 有相同做法 ✅ |
| Opus 額度 | statusLine 的 JSON 有 `rate_limits.five_hour / seven_day`（使用百分比、重置時間）；mod 的 `session.measure` 也有 `rateLimits`（five_hour/seven_day、percentUsed、resetsAt）。**使用者已確認：顯示這份 Claude Code 額度，不是 `agy usage` 裡的 Claude 群組** | mod API ✅；statusLine ⚠️ Neon（Pixel Agents 也這樣做） |
| Neon 在做什麼 | PreToolUse 看到 Bash 指令含 `agy -p` 就標記「工作中」。**背景執行時 PostToolUse 在啟動當下就觸發，不是結束時**，所以完成要另外監看輸出檔或程序 | Neon；和我們實際觀察到的行為一致 ✅ |
| Neon 額度 | `agy usage --json`：Gemini 群組的 5 小時／每週剩餘 %、重置時間，**0 token** | ✅ 實測（Neon 給的 `--print /usage` 寫法是錯的） |
| Grok 額度 | `grok usage --json` 存在，但目前回報「需要 Grok 背景服務」而無法使用 → 改靠偵測 429 錯誤和 `.ai/STATE.md` | ✅ 實測（Neon 說「沒有這種指令」，不正確） |
| 額度紀錄 | `.ai/STATE.md` 的「額度」區塊（exhausted_at / resets_at） | 既有規則 |

### Claude Code mod（2.1.335 型別檔）✅
- `$.ui.open` 開 Pane；終端機寬 ≥144 欄（文件另寫 110）才會自動並排。
- `Raster`：字元格，每格可設 24-bit 前景和背景色，最大 512×256 格，`$.ui.blit` 原地重畫 → 用半格字元（▀）做像素圖，1 格 = 2 個縱向像素。
- `Image`：真正的點陣圖，只支援 kitty、Ghostty、iTerm2，**Windows Terminal 只會顯示替代文字**。
- `ui.key`：面板裡的按鍵可以攔截，但面板和輸入框會搶焦點。
- `process.spawn`：mod 可以在 session 開始時開啟外部程式（例如像素視窗）。
- Neon 認為 mod 不適合做可行走的 RPG（重畫有節流）。我的判斷：做低解析度版本可行，但畫質遠不如獨立視窗。

### 單一執行檔的做法
- **Electron + xterm.js + node-pty**：可以做成單一視窗，但 xterm.js 有**中文輸入法候選框位置偏移**的已知 bug（#5734、#5839），Claude TUI 也需要設定防閃爍的環境變數。⚠️ Neon
- **啟動器 + Windows Terminal + 獨立像素視窗**：沒有輸入法和閃爍問題，方向鍵在遊戲視窗自然隔離；代價是有兩個視窗。

### 引擎與美術
- 引擎：Phaser 3/4（原生支援 Tiled 地圖、相機、碰撞）首選；Excalibur 1.0 是 TypeScript 的替代選項；PixiJS 只負責渲染。
- 美術授權：
  - LimeZu Modern Office 付費可用，但**不能把原始 PNG 放進公開 repo**。
  - Kenney 和 MetroCity 是 CC0，可以自由散布。
  - **寶可夢官方圖有 DMCA 風險**（Pokémon Essentials 在 2018 年被下架）。
- AI 生成 sprite 容易產生「假像素」，走路動畫的幀與幀之間也會飄移。**較好的做法是讓 Neon 輸出「調色盤＋文字像素格」，再由腳本轉成 PNG**，像素精確，每一幀也一致。

### 2026-12-03 補充：Opus 額度來源已實測 ✅
- statusLine 已安裝（`~/.claude/statusline.py`），每次更新會寫 `~/.claude/statusline-state.json`：`{updated_at, model, rate_limits, input_keys}`。像素介面直接讀這個檔案即可。
- 真實欄位：`rate_limits.five_hour` / `seven_day` 底下有 `used_percentage`（數字）和 `resets_at`（**Unix 秒數**）。

## 三、旁支發現
- `agy usage` 顯示 **Neon 和 Hydrogen 在同一個「Gemini Models」額度群組**（共用 5 小時和每週上限）。CLAUDE.md 的「Neon → Hydrogen」備援在額度用完時沒有用，只對逾時或單一模型故障有幫助。
- `agy usage` 的「Claude and GPT models」群組（Opus 5.5、Sonnet 5.5）是**透過 agy 使用 Claude 的另一份額度**，和 Claude Code 分開計算；從沒用過時顯示 100%、重置時間 1970-01-01。如果 Claude Code 的額度用完，這份可以考慮當備援。
- 驗證時誤把 `/usage` 當提示送給 agy（Git Bash 轉換了路徑），用掉約 1.6 萬 token 的 Neon 額度。

## 四、可行性與方案

**結論：可行。** 所有資料來源都已驗證；現成作品沒有一個同時做到這次需求的四個重點。

| | 做法 | 優點 | 缺點 |
|---|---|---|---|
| **A（推薦）** | 執行檔同時開 Windows Terminal（跑 `claude`）和獨立像素視窗（Phaser） | 畫質最好；中文輸入完全不受影響；方向鍵只在遊戲視窗有效 | 兩個視窗並排，不是同一個框 |
| B | Electron 單一視窗（xterm.js + node-pty + Phaser） | 最符合「一個畫面」 | xterm.js 中文輸入法候選框跑位；Claude 畫面要處理閃爍；安裝檔大 |
| C | Claude Code mod，在 CLI 旁開面板 | 不用另外的執行檔，資料最即時 | Windows Terminal 只能用字元格拼像素（畫質約 Game Boy 以下）；終端機要很寬；方向鍵和輸入框搶 |
| D | fork Pixel Agents | 辦公室、動畫、額度條都現成 | 架構龐大要跟上游合併；一樣有內嵌終端機的輸入法問題；要大改才能支援 agy、grok 和玩家角色 |

推薦 A 的理由：主要用中文輸入，B 和 D 的輸入法 bug 每天都會碰到。

## 五、可優化之處（借鏡別人的優點）
1. 額度不只變紅：加額度條和重置倒數，剩 10% 時先變黃（Pixel Agents、claude-pixel-office）。
2. 等你核准時：Opus 頭上出現「!」並響提示音（Pixel Agents、clawdagotchi）。
3. 螢幕顏色代表工具：搜尋、讀檔、改檔一眼可辨（pixtuoid）。
4. 閒置行為：沒事做的角色去茶水間（pixtuoid、Cubicle）。
5. Sonnet 子代理動態出場：從門口走進來，做完離開（pixel-office Phaser 版）。
6. 走到角色前的資訊卡：目前任務、已跑多久、上一次結果、額度、最近幾筆歷史（AI Town、Star-Office-UI）。
7. 美術流程：Neon 輸出「調色盤＋文字像素格」，腳本轉 PNG，像素精確、每幀一致。
8. 避免殭屍狀態：加逾時自動重設（Claw-Empire 的教訓）。

## 六、待決定
1. 架構：A／B／C／D
2. 角色：改用原創的口袋怪獸風生物（不使用寶可夢官方圖）
3. 是否公開到 GitHub（LimeZu 不能公開散布；CC0 沒有限制）
4. 要顯示哪些角色：Opus、Neon、Grok、Sonnet；Hydrogen 要不要另外做一隻
