# Verification skill 前置說明

## 為什麼現在不建 skill
- `/pstack:create-verification-skill` 交出 skill 之前，一定要照它自己的步驟**實際跑一次**：啟動 → 診斷 → 操作一個功能 → 留證據 → 清理。現在還沒有 app 可以跑，產出的只會是草稿。
- skill 資料夾只要有 `SKILL.md`，Claude Code 就會在這個專案自動載入它。所以不先放半成品，免得之後的 agent 照著錯誤步驟做。
- 位置確定是 `.claude/skills/verify-pixel-office/`（pstack 的 `.cursor/skills/` 在 Claude Code 對應到 `.claude/skills/`）。

## 時機
1. 你決定架構（README 的四項決定）。
2. 三階段流程：Neon 分析並寫 `.ai/plan.md` → poteto-mode 實作出**第一個能啟動的版本**。
3. 在這個資料夾開 Claude Code，輸入 `/pstack:create-verification-skill`。它會讀程式碼、只問看不出來的事，再產生 skill 並實跑一次。
4. 之後新功能的「完成」都用這個 skill 證明；app 有變動時跑 `/pstack:maintain-verification-skill`。

## app 要先具備的條件（寫進 plan，從第一版就做）
少了這些，verify skill 只能截圖猜結果，或者會去動到你真正的額度。

1. **資料來源路徑可以換**：用環境變數（例如 `PIXEL_OFFICE_DATA_DIR`）指定 statusline-state.json、agy usage 輸出、STATE.md、事件檔的位置。驗證時餵假資料，就能測「額度用完」，不必真的把額度用完。
2. **注入事件的小工具**（`scripts/emit.py`，「先做工具」原則）：
   - `emit.py quota --model neon --remaining 0 --resets-at ...`
   - `emit.py activity --model grok --state working --task "X 搜尋：..."`
   - `emit.py subagent --start|--stop`
3. **狀態可以用文字讀出來**：例如 `--dump-state`，或在頁面上提供 `window.__pixelOffice.state()`，回傳每個角色的位置、顏色、目前任務，以及玩家座標。文字證據比比對截圖可靠，截圖只當輔助證據。
4. **Doctor**：一個唯讀檢查，回報版本、資料目錄、各來源是否讀得到、最後更新時間。
5. **隔離**：每次驗證用自己的資料目錄和埠號，絕不操作你正在用的那個視窗。

## 依架構的操作方式（harness）
| 架構 | 怎麼按方向鍵、怎麼留證據 |
|---|---|
| A 終端機＋獨立像素視窗 | 像素視窗做成本機網頁（Phaser），用 Playwright 開 Chromium 操作：按鍵、截取 canvas、呼叫 `window.__pixelOffice.state()`。啟動器本身另外檢查：Windows Terminal 和像素視窗兩個程序都有開起來 |
| B Electron 單一視窗 | Playwright 的 Electron 支援（`_electron.launch`），其餘同 A |
| C Claude Code mod | `claude plugin validate`、`claude plugin test`（`*.test.tsx`）、`tsc`；畫面用 mod 測試框架的輸出 |
| D fork Pixel Agents | 沿用上游的測試方式（決定後再查） |

## Feature map 草稿（使用者角度，和架構無關的部分）
正式版會放在 `.claude/skills/verify-pixel-office/features/`。每個檔案固定四個 H2：`Sub-features`、`How to get to it (user POV)`、`Driving it with <harness>`、`Gotchas`。下面先列 5 項，`Driving` 等架構決定後再寫。

### 1. 啟動（launcher）
- Sub-features：執行一個執行檔，同時開出 Claude Code CLI 和像素介面；關掉 CLI 時像素介面也一起關（或提示）。
- 怎麼到：雙擊執行檔（或從開始選單開）。
- 證據：兩個視窗都出現；`claude` 程序的工作目錄正確；doctor 回報各資料來源都讀得到。
- Gotchas：Windows Terminal 沒安裝時的退路；中文輸入法在 CLI 視窗必須正常（這是選 A 的主要理由）。

### 2. 玩家移動（player-move）
- Sub-features：方向鍵移動 Opus 角色；撞到牆和桌子會停下；方向鍵只在像素視窗有焦點時有效。
- 怎麼到：點像素視窗，按上下左右。
- 證據：按鍵前後的玩家座標（文字狀態）＋截圖。
- Gotchas：焦點在 CLI 視窗時按方向鍵，不能移動角色（避免和 Claude Code 的歷史紀錄搶按鍵）。

### 3. 查看角色在做什麼（inspect-card）
- Sub-features：走到角色面前（或按確認鍵）跳出資訊卡：目前任務、已經跑多久、上一次結果、額度、最近幾筆紀錄。
- 怎麼到：移動到 Neon／Grok／Sonnet 旁邊。
- 證據：用 `emit.py activity` 注入「Neon 正在做 X」，走過去後資訊卡顯示 X。
- Gotchas：背景執行的 agy／grok，完成時間不能看 PostToolUse（見 data-sources.md）。

### 4. 額度變色（quota-red）
- Sub-features：剩 10% 以下變黃；用完變紅並顯示重置倒數；重置後恢復原色；讀不到資料時顯示灰色。
- 怎麼到：直接看辦公室裡的角色。
- 證據：`emit.py quota` 注入 0% → 截圖與文字狀態顯示紅色和倒數 → 注入 50% → 恢復原色。
- Gotchas：
  - Neon 和 Hydrogen 共用額度。
  - Opus 的額度來自 statusline-state.json，不是 agy 的 Claude 群組。
  - Claude 給的是「已使用 %」，agy 給的是「剩餘比例」，方向相反。

### 5. 即時狀態（live-activity）
- Sub-features：Opus 呼叫 `agy -p` 時 Neon 切換成工作中；完成後回到閒置；Sonnet 子代理從門口走進來，做完後離開；Opus 等你核准時頭上出現「!」。
- 怎麼到：在 CLI 正常使用 Claude Code。
- 證據：用事件檔注入 → 文字狀態變化；另外做一次真實流程的驗證（真的讓 Claude 叫一次 `agy usage`，不耗 token）。
- Gotchas：每個「工作中」都要有逾時，自動重設，避免角色卡住。

## 「完成」的寫法範例（給 poteto-mode）
```
/pstack:poteto-mode 實作額度變色。done means：用 /verify-pixel-office 注入 Neon 剩 0% 後，
Neon（和 Hydrogen）變紅並顯示倒數；注入 50% 後恢復原色；附前後的文字狀態和截圖。不要改 Opus 額度的來源。
```
