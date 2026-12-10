# 資料來源規格（實作前的已知事實）

像素介面要顯示兩件事：每個模型**在做什麼**，以及**額度剩多少**。下面列出每個來源的取得方式和實際格式。
標記：✅ 實測過；⚠️ 只有文件或 Neon 的說法，實作前要先實測。

## 1. 額度

### Opus（Claude Code 本身）✅ 2026-12-03 實測
**已確認的決定：顯示 Claude Code 自己的額度，不用 `agy usage` 裡的「Claude and GPT models」群組。**

- 來源檔：`~/.claude/statusline-state.json`。由 `~/.claude/statusline.py`（statusLine 指令）在每次狀態列更新時寫入，寫法是先寫暫存檔再替換，讀的時候不會讀到寫一半的內容。
- 格式：
  ```json
  {
    "updated_at": "2026-12-03T22:37:02+08:00",
    "model": "Opus 5.5",
    "rate_limits": {
      "five_hour": { "used_percentage": 25, "resets_at": 1796321400 },
      "seven_day": { "used_percentage": 72, "resets_at": 1796472000 }
    },
    "input_keys": ["context_window", "cost", "cwd", "..."]
  }
  ```
- 要注意：
  - `used_percentage` 是**已使用**的百分比。
  - `resets_at` 是 **Unix 秒數**，不是 ISO 字串（官方文件寫的不對）。
  - 只有 Claude Code 開著、狀態列有更新時才會寫入。用 `updated_at` 判斷資料是否過期，太舊就顯示「未知」，不要顯示舊數字。
  - 同時開好幾個 session 時，大家寫同一個檔案。額度是帳號層級的數字，所以最後一筆就是對的。
  - 模型 hook 設定裝的辦公室狀態列（`pixel-statusline.js`）也寫這個檔案，多一個欄位 `"writer": "pixel-office"`。讀的時候照樣讀得懂；模型 hook 設定判斷「你自己的狀態列已經會記錄額度」時，不算帶這個欄位的檔案。
- 備選：Claude Code mod 的 `session.measure` 也有 `rateLimits`（five_hour／seven_day、percentUsed、resetsAt），選架構 C 時用這個。

### Neon／Hydrogen（agy）✅ 實測，不耗 token
- 指令：`agy usage --json`。每次約 1 秒，不耗 token，可以定時輪詢（建議 60 秒一次）。
- 格式（只列會用到的欄位）：
  ```json
  {
    "status": "SUCCESS",
    "command": { "name": "usage", "data": { "groups": [
      { "name": "Gemini Models",
        "description": "Models within this group: Gemini 4 Neon, Gemini 4 Carbon, Gemini 4 Hydrogen, Orchestrator (Neon), ...",
        "buckets": [
          { "id": "gemini-weekly", "window": "weekly", "remaining_fraction": 0.88, "reset_time": "2026-12-09T15:27:36Z" },
          { "id": "gemini-5h",     "window": "5h",     "remaining_fraction": 0.79, "reset_time": "2026-12-03T18:11:09Z" }
        ] },
      { "name": "Claude and GPT models", "...": "不要拿來顯示 Opus" }
    ] } }
  }
  ```
- 要注意：
  - `remaining_fraction` 是**剩餘**比例（0～1），和 Claude 的「已使用 %」方向相反。程式內部統一換算成「剩餘 %」。
  - `reset_time` 是 UTC 的 ISO 字串。
  - Neon 和 Hydrogen 在同一個群組，共用額度。如果 Hydrogen 也做成角色，兩個角色要一起變色。
  - 沒用過的群組會顯示剩 100%、重置時間 1970-01-01，要當成「沒有資料」處理。
  - 用群組的 `description` 判斷哪些模型屬於這個群組，不要寫死群組名稱。
  - 某個群組的每週額度用完時，同群組的 5 小時 bucket 會變成停用：帶 `"disabled": true`，沒有 `reset_time`。2026-12-09 實測的樣子：
    `{ "id": "3p-5h", "window": "5h", "disabled": true, "remaining_fraction": 1 }`
    它現在不限制任何東西，所以辦公室解析時直接丟掉它（0.3.1 起）。0.3.0 以前會因為缺 `reset_time` 整份讀不懂，連其他群組的額度也看不到。

### Grok ✅ 實測（無法直接查）
- `grok usage --json` 存在，但目前回報「需要 Grok 的背景服務」而無法使用。
- 替代做法：讀專案 `.ai/STATE.md` 的「額度」區塊。Claude 遇到 429 時會記一行：
  `- <模型 ID> exhausted_at=<ISO 8601> resets_at=<ISO 8601>`
- 讀哪一份：每個房間讀自己專案的 `.ai/STATE.md`（12/10 第 11 點）。釘選的房間讀它資料夾裡的那份；沒釘選的房間讀它最近一個事件的 cwd 底下那份。Grok 的顏色和分工板上暫停的選項，看目前房間自己的那一份。

### Codex（ChatGPT）⚠️ 非官方格式（12/9 第 4 點）
- Codex 沒有公開的額度 API。社群的做法：讀 `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` 裡最新一筆 `payload.type === "token_count"` 的事件，`rate_limits.primary` 是 5 小時窗、`secondary` 是每週窗，各有 `used_percent`、`window_minutes` 和重置時間（`resets_at` 秒數，或舊版的 `resets_in_seconds`）。
- `codex exec` 寫的 `rate_limits` 可能是 `null`，所以辦公室會往前看最近 8 個檔案，每個只讀最後 512 KB。
- 讀不到、格式不對，或最新一筆超過 24 小時，就顯示「未知」（灰色）。隔離模式讀 `<data dir>/codex-sessions/`，不碰真的 `~/.codex`。
- 這個格式不是官方文件，Codex 改版可能會變：變了就是灰色，不會猜。
- 窗口的長度看 `window_minutes`（12/10 第 6 點）：1440 分鐘以內算 5 小時窗，20160 分鐘（14 天）以內算每週，更長算每月；沒有 `window_minutes` 時照舊，`primary` 是 5 小時、`secondary` 是每週。免費方案只有一個每月的窗口（放在 `primary`），所以主控桌的額度條顯示它，分工板寫「Codex 每月 N%」，額度恢復的通知寫「Codex 每月額度恢復了」；有每週也有每月時，分工板看比較長的那個。
- 每 15 秒讀一次（以前是 60 秒）；檔案的路徑、大小和修改時間都沒變時，用上次讀到的結果，不重讀（只記在記憶體）。

### 登入狀態（模型帳號視窗，12/9 第 4 點）
- 只在模型帳號視窗開著時檢查（每 5 秒一次，一次一個指令，每個最多 15 秒），加上還沒從選單選過主控之前，每次啟動檢查一次（照 Claude Code → agy → Codex 找第一個已登入的）。都不花 token。
- Claude Code：`claude auth status --json`，只讀 `loggedIn`，其他欄位（email、組織、id）一律不讀、不存、不顯示。
- agy：沒有登入狀態指令，用 `agy usage --json`：回 `"status": "SUCCESS"` 算已登入。
- Codex：`codex login status`，結束碼 0 是已登入，1 是未登入。
- Grok：`grok models`（不花 token），開頭寫「You are logged in」算已登入；訊息說沒登入或要你登入（not logged in、grok login、unauthorized…）算未登入，其他算「讀不到」。12/10 起不用 `grok usage`：有些方案登入了也只回「can't show your plan's usage here yet」。
- 每個指令都在家目錄執行（不是專案資料夾），一次一個，stdin 馬上關掉；逾時或輸出太多時連它開的子程序一起結束。只有 stdout 當 JSON 讀，stderr 只用來判斷「要求登入」。npm 裝的 CLI（`.cmd`）透過 System32 的 cmd 執行，路徑裡有 `%`、`!`、`"`、`^`、`&`、`|`、`<`、`>` 的不執行（算讀不到）。
- 指令在 PATH 上找不到就是「沒有安裝」（只看完整路徑的 PATH 資料夾，不選 `.ps1`）。隔離模式只看 `PIXEL_OFFICE_PATH`，只透過 `PIXEL_OFFICE_STATUS_CMD` 這個測試腳本問登入，絕不執行真的 CLI。

### 額度的顯示規則（研究結論）
- 剩 10% 以下變黃，用完變紅，頭上顯示重置倒數。
- 資料過期或讀不到時顯示「未知」（灰色），不要沿用舊顏色。

## 2. 在做什麼

| 角色 | 偵測方式 | 狀態 |
|---|---|---|
| Opus | Claude Code hooks：`PreToolUse`／`PostToolUse`（工具名稱和參數）、`Stop`（回合結束）、`Notification`、`PermissionRequest`（等你核准） | ✅ 事件名稱已在 2.1.335 的設定結構描述確認；設 `"async": true` 就不會拖慢 Claude |
| Neon／Hydrogen | `PreToolUse` 看到 Bash 指令含 `agy -p` 就標成「工作中」，從 `--model` 判斷是哪一隻（Carbon 坐 Neon 的桌子）；`--model` 有模型 id 的形狀（`gemini-…`／`claude-…`，48 字以內，遮罩後不變）時記在事件的 `delegate_model`，角色的樣子照它（Carbon 是 Cinda）；指令的其他部分都不記 | ✅ 指令格式固定（gemini-neon skill） |
| Grok | 同上，指令含 `grok -p` | ✅ |
| Sonnet 子代理 | `SubagentStart`／`SubagentStop` | ✅ 事件存在；payload 欄位還沒實測 |
| Codex（主控） | Codex 自己的 hooks（12/10 第 6 點，見下面）| ✅ 事件和欄位照官方文件；Windows 用哪個 shell 執行 hook 文件沒寫 |
| 背景執行的完成時間 | 背景 Bash 的 `PostToolUse` 在**啟動當下**就觸發，不代表完成。另外監看輸出檔或程序，或者試試 `TaskCreated`／`TaskCompleted` 事件 | ⚠️ `TaskCompleted` 是否涵蓋背景 Bash，實作前要實測 |

### Codex 的 hook（12/10 第 6 點）
- 官方文件：Codex 的 `hooks.json` 在 `~/.codex/`（設了 `CODEX_HOME` 就在那裡），格式和 Claude Code 的 `hooks` 一樣：事件 → `[{ matcher?, hooks: [{ type: "command", command, timeout?, async? }] }]`。預設 timeout 600 秒，SessionEnd 最多 3 秒（預設 1 秒）。新的 hook 要在 Codex 的 `/hooks` 信任才會執行（看指令的雜湊，改了要重新信任）。
- 辦公室掛 9 個事件：SessionStart、UserPromptSubmit、PreToolUse、PostToolUse、PermissionRequest（`"matcher": ".*"`）、Stop、SubagentStart、SubagentStop 都 `"async": true`、`"timeout": 5`；SessionEnd 同步、`"timeout": 3`。
- 指令：辦公室資料夾裡的 `pixel-office-codex-hook.cmd`，只有一行 `@"<exe>" --hook --codex`（CRLF）。`command` 直接寫它的路徑、不加引號，因為文件沒寫 Windows 用 cmd 還是 PowerShell：不加引號的路徑兩種都能跑，所以路徑只允許磁碟代號、`\`、英文字母、數字、`.`、`_`、`-` 和非英文的文字（白名單）。cmd 用 OEM 字碼頁讀 `.cmd` 檔，所以轉接檔裡的 exe 路徑只能是 ASCII。辦公室只認得執行 `pixel-office-codex-hook.cmd`、或用辦公室的 exe 跑 `--hook --codex` 的 hook；拿掉時，`hooks.json` 裡沒有辦公室的 hook 了才刪轉接檔。
- 欄位：`session_id`、`cwd`、`hook_event_name`、`model`、`tool_name`（`Bash`、`apply_patch`、`mcp__<server>__<tool>`）、`tool_use_id`；SubagentStart／Stop 有 `agent_id`、`agent_type`；工具事件沒有 `agent_id`，所以子代理的工具步驟分不出來，算在主控桌。辦公室只記這些固定欄位，事件帶 `codex: { model }`；不記 `prompt`、`last_assistant_message`、`tool_input`、`tool_response`、`transcript_path`。
- 環境變數 `CLAUDECODE=1`（Claude Code 的 Bash 工具裡跑的 Codex）時不記錄。

建議做法：hook 只負責把事件附加寫進一個 JSONL 檔（例如 `~/.claude/pixel-office/events.jsonl`），像素介面去讀這個檔。這樣 hook 很簡單，介面也不必和 Claude Code 綁在一起。

## 3. 防呆（借鏡 Claw-Empire）
- 每個「工作中」狀態都設逾時：太久沒有新事件就自動回到閒置，避免角色卡在「工作中」。
- 事件檔要限制大小或定期輪替。
