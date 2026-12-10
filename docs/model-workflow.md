# 多模型分工與工作流程

開發這個專案時，Claude Code 會搭配 agy（Gemini）和 Grok 一起用。這份文件把分工、三階段開發流程、額度備援，以及 2026-12-08 到 12-13 的「只用 Claude」暫行分工畫成圖。
像素辦公室的分工板（第 6 節）可以選這些分工，並寫成 Claude Code 會載入的規則檔。

> 規則以 `~/.claude/CLAUDE.md` 為準；分工板寫出 `~/.claude/rules/pixel-office-workflow.md` 之後，席位由誰擔任以那個檔案為準。兩邊不一致時，照它們做，再回來更新這份文件。

## 1. 模型與額度群組

同一個群組裡的模型共用額度：有每週額度，也有 5 小時額度。每週額度用完時，5 小時額度也會跟著停用。

```mermaid
flowchart LR
  subgraph CC["Claude Code 訂閱"]
    Fable["Fable 5.2<br/>能力最強"]
    Opus["Opus 5.5<br/>主控"]
    Sonnet["Sonnet 5.5"]
    Haiku["Haiku 5.5"]
  end
  subgraph AG["agy：Gemini 群組"]
    Neon["Gemini 4 Neon"]
    Carbon["Gemini 4 Carbon"]
    Hydrogen["Gemini 4 Hydrogen"]
  end
  subgraph AC["agy：Claude 群組"]
    AOpus["agy 的 Opus 5.5"]
    ASonnet["agy 的 Sonnet 5.5"]
  end
  subgraph XA["xAI"]
    Grok["Grok"]
  end
```

Claude 各模型的相對成本（依 API 定價；訂閱額度也是越貴的模型用得越快）：

| 模型 | 成本（Opus = 1） | 適合做什麼 |
|---|---|---|
| Fable 5.2 | 2 | 最難的判斷、高風險審查 |
| Opus 5.5 | 1 | 主控：規劃、寫程式、最終判斷 |
| Sonnet 5.5 | 0.5 | 一般審查、日常寫程式 |
| Haiku 5.5 | 約 0.025 | 搜尋、整理、摘要 |

## 2. 平常的分工

只有主控會改檔，其他模型都只讀資料、提供意見。

```mermaid
flowchart TD
  U(["使用者"]) --> O["Opus 主控<br/>規劃、寫程式、跑測試、最終判斷<br/>自己用 WebSearch 做 Google 研究"]
  O -->|"大量讀檔"| N["Neon（gemini-neon）"]
  O -->|"程式碼審查、一致性檢查"| N
  O -->|"X 搜尋、社群反應"| G["Grok（grok-x）"]
  N -.->|"結果"| O
  G -.->|"社群訊號"| O
```

- Grok 只做研究，任何和程式碼有關的工作都不用 Grok。
- Google 和 X 兩邊都要查時同時進行：先用背景執行叫 Grok 搜 X，主控接著馬上自己查 Google，不等 Grok 跑完（2026-12-10 起）。
- 彙整研究結果時要交叉比對。X 上的貼文只算「社群訊號」，結論以官方或可信來源為準。

## 3. 三階段開發流程

多檔案改動、新功能、重構，或使用者說「照流程做」時，走這個流程。

```mermaid
flowchart TD
  T{"多檔案改動、新功能、重構<br/>或使用者說「照流程做」？"} -->|否| D["直接修改、跑測試"]
  T -->|是| A["階段 1：分析（唯讀）<br/>寫 .ai/plan.md"]
  A --> I["階段 2：實作（Opus，poteto-mode）<br/>寫程式、跑測試<br/>偏離計畫就更新 plan.md"]
  I --> P["把 git diff 存成 .ai/diff.patch"]
  P --> R["階段 3：審查與一致性檢查"]
  R --> F{"有合理的問題？"}
  F -->|沒有| Rep["回報：每一點、是否採納、理由、測試結果"]
  F -->|有| X["Opus 修正、重跑測試"]
  X --> H{"有 high 等級的問題<br/>而且還沒審滿兩輪？"}
  H -->|是| R
  H -->|否| Rep
```

| 階段 | 平常 | 暫行分工（見第 5 節） |
|---|---|---|
| 1 分析 | Neon（conversation_id 記到 STATE.md） | Opus 主控自己做 |
| 2 實作 | Opus | Opus |
| 3 審查 | Neon（用 `-r` 接分析階段的對話） | 一般：Sonnet 子代理；高風險：Fable 子代理 |

## 4. 額度備援

呼叫任何模型之前，先看 `.ai/STATE.md` 的「## 額度」區塊。

```mermaid
flowchart TD
  S["要呼叫某個模型"] --> Q{"額度區塊裡有它？"}
  Q -->|沒有| C["照常呼叫"]
  Q -->|有| RS{"resets_at 已經過了？"}
  RS -->|還沒| NX["跳過，改走下一順位<br/>回報時說明品質可能下降"]
  RS -->|過了| C2["照常呼叫<br/>成功後刪掉那一行"]
  C --> E{"結果"}
  E -->|"回報 quota"| W["記一行，改走下一順位"]
  E -->|"重試後仍逾時"| NX2["這次改走下一順位<br/>不記成用完"]
  E -->|成功| OK["使用結果"]
```

額度區塊的格式（辦公室也會讀，以 `- ` 開頭的行一定要符合這個格式；縮排的說明行會被略過）：

```text
- <模型 ID> exhausted_at=<ISO 8601 時間> resets_at=<ISO 8601 時間>
```

各種工作的備援順序（Google 研究由主控自己用 WebSearch 查，不需要備援）：

```mermaid
flowchart LR
  subgraph G2["X 研究"]
    x1["Grok"] --> x2["Neon<br/>限定 site:x.com"] --> x3["Claude WebSearch"]
  end
  subgraph G3["程式碼審查"]
    r1["Neon"] --> r2["Hydrogen"] --> r3["Claude 子代理<br/>Sonnet、全新 context、只讀"]
  end
```

- Hydrogen 和 Neon 共用 Gemini 群組的額度。Neon 因為額度用完而停用時，Hydrogen 一起跳過；Hydrogen 只在 Neon 逾時時使用。
- 主控（Opus）的額度用完時，請使用者改用 agy 互動模式接手，讓它讀 `.ai/STATE.md` 和 `.ai/plan.md` 繼續做。

## 5. 暫行分工：只用 Claude（2026-12-08 到 12-13）

**原因**：12/8 查到 agy 的 Gemini 群組每週額度只剩約 8%，agy 的 Claude 群組是 0%。這段期間只用 Claude，Gemini 剩下的額度留作保險：只有在 Claude Code 也用完時，才用 agy 接手。

```mermaid
flowchart TD
  O["Opus 主控<br/>也負責階段 1 分析、Google 研究"]
  O -->|"大量讀檔、log"| H["Haiku 子代理<br/>只讀，effort medium"]
  O -->|"一般審查"| S["Sonnet 子代理<br/>全新 context、只讀，effort high"]
  O -->|"高風險審查"| F["Fable 子代理<br/>全新 context、只讀，effort medium"]
  O -->|"X 搜尋"| G["Grok（不變）"]
  O -.->|"只有 Claude Code 額度用完時<br/>改用 agy 接手"| Gem["Neon、Carbon、Hydrogen<br/>暫停，留作保險"]
```

審查要派哪個模型：

```mermaid
flowchart TD
  R["要審查一份 diff"] --> K{"是否屬於以下任一項？<br/>發布前、安裝與自動更新、<br/>設定檔與 hook、隱私與上傳、大型重構"}
  K -->|是| F["Fable 子代理"]
  K -->|否| S["Sonnet 子代理"]
  F --> In["只給 plan.md、diff.patch 和 diff 碰到的檔案<br/>不給主控的推論"]
  S --> In
```

pstack 的席位：

| 席位 | 平常 | 暫行分工 |
|---|---|---|
| interrogate 審查席 | Fable、Opus、Neon | Fable、Opus、Sonnet |
| arena 評審席 | Opus、Neon | 只剩 Opus（評審不能和主控同一家，所以 Neon 那席空著，盡量不用 arena） |
| arena 寫程式席 | Fable、Opus、主控模型 | 不變 |

省 Claude 額度的習慣：

- 主控能直接做的就不開子代理，因為每個子代理都要從頭讀檔。
- 子代理預設用 Sonnet，Fable 只用在高風險審查。
- 不跑多代理的大型流程，例如 Workflow、ultra 審查。

時間表：

| 時間（+08:00） | 事件 |
|---|---|
| 12/08 23:52 | 開始暫行分工。Neon、Hydrogen 在 STATE.md 的額度區塊記為暫停 |
| 12/09 | 暫行分工改由分工板管理：套用「只用 Claude」，期限到 Gemini 每週額度重置；`~/.claude/CLAUDE.md` 的暫行分工段落和 Windows 排程提醒都拿掉 |
| 12/11 17:56 | agy 的 Claude 群組每週額度重置，辦公室派 Koru 來通知 |
| 12/13 06:23 | Gemini 群組每週額度重置，暫行分工到期。辦公室派 Prizu 通知額度恢復，Koru 通知「暫行分工到期」；點通知打開分工板，按 Enter 就改回標準分工 |

提醒的做法（12/9 起）：

- 由辦公室負責（第 6 節）。用完或低於 10% 的每週額度，辦公室會記住它的重置時間，時間一到就派小生物來通知，也會跳 Windows 通知。
- 辦公室沒開時錯過的提醒，下次開啟時會補上。
- 12/8 到 12/9 曾用 Windows 工作排程器和本機腳本提醒，已經刪掉。

## 6. 辦公室的分工板（M8）

第 2～5 節的分工已經做進辦公室：牆上的白板（出生點正上方）打開分工板，每個席位由誰做、期限到什麼時候，都在那裡選。

| 要顯示的東西 | 資料來源 | 辦公室現況 |
|---|---|---|
| 誰擔任哪個角色、暫行分工的期限 | 分工板寫出的 `~/.claude/rules/pixel-office-workflow.md`；設定存在 `%APPDATA%\claude-pixel-office\workflow.json` | 分工板可以選、存成模板、寫入；Claude Code 開新 session 時自動載入規則檔。「停用」會刪掉規則檔，回到照 CLAUDE.md 做；解除安裝不會刪它 |
| 各群組的每週剩餘額度和重置時間 | `agy usage --json` 的 `weekly` bucket、Claude Code 狀態列的 7 天額度、Codex 的 `~/.codex/sessions` 紀錄（免費方案只有每月的額度） | 分工板每個選項旁邊顯示「Gemini 每週 N%」等；Codex 寫「Codex 每週 N%」或「Codex 每月 N%」 |
| 暫停或用完的模型 | 綁定專案 `.ai/STATE.md` 的「## 額度」區塊，以及 agy 群組用完 | 選項變灰，寫出恢復時間，仍然可以選 |
| 額度重置的提醒 | 同上，每次讀到新的額度就比對 | 每週額度用完或低於 10% 時記住它的重置時間，時間一到，Prizu 或 Koru 就走過來通知（找我紀錄、通知條、Windows 通知）。和原本的 Windows 排程提醒一樣看時間，不等新的讀數，因為 Claude Code 的額度只在它執行時更新 |
| 暫行分工到期 | 寫入時選的期限（Gemini 或 agy Claude 的每週重置時間，或 Codex 的額度重置（免費方案是每月）） | 到期時 Koru 走過來說「暫行分工到期，點這裡改回標準分工」；點了打開分工板，按 Enter 才改回來 |

各席位的選項（推薦的排第一個，後面寫「（推薦）」）：

| 席位 | 選項 |
|---|---|
| 階段 1 分析 | Neon High（推薦）、Carbon High、Hydrogen High、主控自己做、Fable 子代理 medium、Sonnet 子代理 high |
| 一般審查 | Neon High（推薦）、Carbon High、Hydrogen High、Fable 子代理 medium、Opus 子代理 medium、Sonnet 子代理 high、Sonnet 子代理 medium |
| 高風險審查 | Neon High（推薦）、Neon XHigh、Carbon High、Fable 子代理 medium、Opus 子代理 high、Sonnet 子代理 high |
| Google 研究 | 主控直接用 WebSearch（推薦）、Neon High、Hydrogen High、Sonnet 子代理 medium |
| X 研究 | Grok（推薦）、Neon（限定 site:x.com）、主控直接用 WebSearch |
| 大量讀檔、log | Neon High（推薦）、Hydrogen High、Haiku 子代理 medium、Sonnet 子代理 medium |

- agy 的選項只有 `agy models` 列出那個模型時才能寫入。
- Grok 只出現在 X 研究。
- pstack interrogate 的第三審查席跟著「一般審查」。arena 的第二評審席只在一般審查是 Gemini 時由同一個模型擔任；是 Claude 時空著，因為評審不能和主控同一家。
- 內建模板：
  - 標準分工（推薦）：第 2 節的分工。
  - 只用 Claude：第 5 節的暫行分工。
  - 省額度：不用 Fable，也不用 Gemini。
- 規則檔只對 Claude Code 有效。agy 當主控時不讀 `~/.claude/rules`，照 STATE.md 做。
- 已經開著的 session 不會自動更新，要請它重讀規則檔。

還沒做的：

- 刪掉 CLAUDE.md 的「暫行分工」一段、Windows 排程提醒和提醒腳本，改由辦公室通知。這要使用者同意後才做（計畫 D12）。
- 在辦公室裡標出各席位現在由誰擔任，例如審查席坐的是 Neon 還是 Sonnet。
