# 需求：Claude Code 多模型狀態的像素 RPG 介面（研究階段，尚未實作）

## 使用者需求（原意整理）
- 開啟 Claude Code CLI 時，同時開啟一個 UI：像 RPG Maker 的像素風格，場景是辦公室內部。
- 每個 AI 模型是一個角色（使用者原本想用寶可夢，也可以是其他角色）。角色與場景設計由 Neon 負責。
- 主控模型 Opus 5.5 也是一個角色，由使用者用上下左右鍵移動。
- 走到其他角色（模型）面前，可以看到該模型目前正在做的事。
- 某個模型額度（流量）用完時，該角色變成紅色。
- 啟動方式：一個執行檔，啟動後同時顯示原本的 Claude Code CLI 介面和 RPG 介面。

## 目前的多模型環境（Windows 11、Claude Code 2.1.335、Node v26、Python 3.15）
- Opus 5.5（Claude Code 主控，唯一會改檔）
- Neon = Gemini 4 Neon，透過 Antigravity CLI `agy -p ... --mode plan --output-format json`（agy 1.5.23）；備援 gemini-4-hydrogen-high
- Grok，透過 Grok Build CLI `grok -p ... --output-format json`（grok 1.0.100），只做 X 搜尋
- Claude Sonnet 子代理（程式碼審查的最後備援）
- Neon/Grok 是 Opus 在 Bash 工具裡呼叫的（常以背景執行）。
- 額度狀態記在專案的 `.ai/STATE.md`「額度」區塊，格式：`- <模型 ID> exhausted_at=<ISO8601> resets_at=<ISO8601>`
- 已有一個 PreToolUse hook（Bash|PowerShell）擋掉放寬權限的 agy/grok 參數。

## 這一輪只做
1. 評估可行性。
2. 找網路上有同樣想法的人和他們的成品（不限寶可夢），記錄優點。
3. 列出可行性與可優化之處，最後由使用者決定。

## 已確認的需求（2026-12-03）
- **Opus 角色的額度，要顯示 Claude Code 自己的額度**：statusLine 的 `rate_limits`，或 mod `session.measure` 的 `five_hour` / `seven_day`。
  **不要**用 `agy usage` 裡的「Claude and GPT models」群組。那是透過 agy（Antigravity）使用 Claude 的另一份獨立額度，和 Claude Code 無關；沒用過時重置時間會顯示 1970-01-01。

## 使用者的決定與新需求（2026-12-04）
四項決定：
1. 架構：**A**（原生終端機＋獨立像素視窗）
2. 角色：**原創的口袋怪獸風生物**，由 Neon 設計
3. **公開到 GitHub**（美術只能用原創或 CC0 素材）
4. 顯示的角色：**Opus、Neon、Grok、Sonnet、Hydrogen**（Neon 和 Hydrogen 共用額度，使用者已知道）

新需求：
1. **Opus 額度備援**：平常顯示 Claude Code 自己的額度；Claude Code 額度用完時，可以改用 agy 裡的 Opus 5.5，並在像素視窗顯示和通知。
2. **工作狀態**：除了「工作中」，還可以有「指派中」「驗證中」等狀態，由 Claude 決定，簡潔就好。角色在工作時，玩家走到它面前會自動跳出視窗，顯示目前在跑的指令；視窗背景半透明，不擋住其他素材。
3. **檔案櫃**：玩家靠近互動，可以分別看 skill 和 CLAUDE.md 檔案。
4. **桌面寵物**：開機時啟動，功能之後參考別人的作品再定。**最後才做**。
5. **玩家改成獨立角色**：「我」不再是 Opus；Opus 改成一隻原創生物，和其他模型一樣。
6. **AI 找我**：
   - 模型工作完成後，會走向玩家。
   - 檔案櫃旁邊放一個 file 圖示，點開是 log，記錄「AI 找我」的紀錄：只寫誰找我、完成了什麼，不顯示指令。
   - AI 找我的時候，右下角跳通知，並播放通知音效。
7. 研究裡的 **8 個值得借鏡的做法全部採用**。
8. 引擎用 **Phaser**。分工：Neon 負責美術（Grok 可以幫忙），程式由 Claude 處理。
9. 研究中「三方說法不一致」的四處：
   - 第 1 處的結論：要做**可以走動的 RPG，並有走路動畫**。
   - 其餘三處是 Neon 的錯誤，由 Claude 判斷。
10. 有疑慮先提出，使用者確認後才正式開始。
