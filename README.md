# claude_pixel_mcp：Claude Code 多模型狀態的像素 RPG 介面

開啟 Claude Code 時，同時開一個 RPG Maker 風格的像素辦公室：
- 每個 AI 模型（Opus、Neon、Grok、Sonnet、Hydrogen）是一隻原創生物。
- 你自己是一個獨立角色，用方向鍵走動，或用滑鼠左鍵點一下要去的地方，走到模型面前就能看到它在做什麼。
- 哪個模型額度用完，那隻生物就變紅。

## 目前狀態（2026-12-08）
M1～M6 已完成；0.2.0 加上雙擊直接開上次的專案和自動更新；之後每個專案有自己的房間（上方分頁）。

現在能做的事：
- **滑鼠走路**：左鍵點地板，角色會一格一格走過去；點角色（或它的桌子），會走到它面前，看到它的資訊卡；點終端機、控制台、檔案圖示、檔案櫃、白板或更新箱子，會走到旁邊再打開。走到一半按方向鍵就改用鍵盤，再點別的地方就改去那裡。有視窗開著時，點視窗外面（辦公室視窗裡的任何地方，包括分頁和通知條）會關掉視窗，效果和一路按 Esc 到關掉一樣，這一下不走路、不換分頁、不觸發通知條；點視窗裡面沒有作用；視窗正在忙（切換中、開終端機、寫入中）時不關。辦公室視窗不在最前面時，那一下只把它叫到前面。
- **額度顏色**：桌上的額度條剩不到 10% 時變黃（角色本身不變色）；用完時額度條和角色都變紅，並倒數重置時間；資料太舊時角色變灰、額度條換成「?」。
- **即時活動**：靠 Claude Code 的 hook 得知每個模型在工作、等你核准、委派、驗證或閒著；也認得 `agy -p`（Neon、Hydrogen）和 `grok -p`（Grok）。
- **角色和顏色**：角色的樣子跟著它實際用的模型，同一家的模型是同一種動物、換顏色。Claude 是貓頭鷹：Koru（Opus，橘）、Melo（Sonnet，薄荷綠）、Lumi（Haiku，萊姆綠）、Vela（Fable，寶藍）；Gemini 是蛇：Prizu（Neon，紅）、Piko（Hydrogen，冰藍）、Cinda（Carbon，近黑帶橘紅）；Grok 是紫色星星 Zixi；ChatGPT（Codex）是銀白色的貓 Tobi。桌子照模型排：主控桌換成 agy 的 Neon 時，坐在那裡的會變成蛇；Claude 叫 Carbon 做事時，Cinda 坐在 Prizu 的桌子。每張桌子下面有一行小字，寫這張桌子在目前的分工裡負責哪些席位（照分工板寫入的分工，沒寫過就照標準分工）；交給 Codex 的席位寫在 Melo 的桌子下，另起一行，例如「Codex：審查」。
- **資訊卡**：走到忙碌的角色面前，會用白話說明它在做什麼（不顯示指令），並列出專案、已經跑多久和最近幾件事。面對閒置的角色時也會出現，寫「閒置中」。
- **桌上的螢幕**：依角色正在用的工具類型發出不同顏色的光。
- **AI 找我**：模型需要你的時候（等你核准、Opus 做完一整件工作、Opus 額度用完），角色會走到你旁邊說「找你！」，並跳出 Windows 通知、播放音效；點一下通知會把視窗帶到最前面。「做完一整件工作」是指那一輪停下、背景工作都跑完，而且停下 3 秒後那個對話還開著：背景還有工作在跑的不算；專案裡由腳本跑的一次性 `claude -p` 停下後馬上結束，也不算，所以不會在主對話還在做的時候來找你；3 秒內又開始工作的也不算。Opus 做完後頭上會留著「！」等你回覆（走到它旁邊看過、再走開就收起來），把 `find-me-sound.wav`、`find-me-sound.mp3` 或 `find-me-sound.ogg` 放進 `%APPDATA%\claude-pixel-office\` 即可換成自己的通知音效。委派出去的工作（`agy -p`、`grok -p`、子代理）做完時，角色會走過來說「做完了！」，這種不跳通知。走到檔案圖示 `f` 旁按 Enter，或點它，可以看紀錄。
- **頭上的「!」**：等你核准或回覆的角色頭上會有「!」。走到它旁邊看過、再走開，「!」就收起來；它下次再等你時會再出現。
- **檔案櫃**：在檔案櫃旁按 Enter，或點它，可以瀏覽 `CLAUDE.md`、skills 和 plugin 的 skills（唯讀，不顯示完整路徑）。
- **新手教學**：按 `M` 開的選單選「使用說明」，打開看圖的新手教學：一頁一張圖、最多兩行字，←→ 換頁，Esc 或點視窗外面關閉，最後一頁按 Enter 打開完整的使用說明。第一次啟動時會自動開一次（模型 hook 設定也要自動開時，等它關掉再開）；看過了記在 `settings.json`，之後不會再自動開。
- **使用說明**：檔案櫃最後一個分頁「使用說明」寫著怎麼走路、每樣東西和每隻角色、AI 找我、分工板、第一次設定和常見問題，給要查細節的人看。每個視窗的標題下面都有一行說明這個視窗做什麼。
- **選單**：按 `M` 或 `Esc` 開選單，有四項：「切換模型」「串接模型」「模型 hook 設定」「使用說明」，↑↓ 選、Enter 進入、Esc 或 `M` 關閉。選單裡的每一列也可以用滑鼠左鍵點：點一列就是選它再按 Enter（模型用那一列目前的強度），點「▲ 上面還有」「▼ 下面還有」會捲到看不到的那個模型。
- **模型切換**：在終端機旁按 Enter、點終端機，或按 `M` 選「切換模型」，切換主控是 Claude Code 還是 agy 的模型。每個模型一列：Claude Code 的 Opus、Sonnet、Haiku、Fable，接著是 `agy models` 列出的所有模型（先 Claude、再 Gemini，沒有強度的 Orchestrator 排最後）。↑↓ 選模型，←→ 選強度，到頭就停；Claude Code 從 Medium（它自己的預設）開始，agy 從 High 開始，目前的主控從它現在的強度開始。Claude Code 一律用 `claude --model <別名> --effort <強度>` 開（會蓋過你在 Claude Code 自己設定的預設模型和強度，選單上看到的就是會用的），選的模型和強度記在 `controller.json`，下次打開選單從那裡開始。每次打開模型清單，都先列出上次的清單（標著「偵測模型中…」），同時重新跑一次 `agy models`（不等 5 分鐘的快取）、重查 Codex 有沒有登入；回來之後原地換成新的清單（標著「已更新」），游標和每一列的強度留在原本那一列，新的模型插進來，消失的拿掉；偵測失敗時留著舊清單。從 `M` 選單進來的，Esc 回到選單；從終端機、通知條或 Windows 通知直接打開的，Esc 直接關閉。主控換成 Neon 或 Carbon 時，Koru 的額度改看 agy 的 Gemini 額度。選好模型按 Enter 之後，第二步選要接哪個對話：列出這個專案的對話，最新的排最上面（游標預設在這），每一列顯示對話的標題（Claude Code 自動取的那個，就是它放在終端機分頁上的字；用 `/rename` 取過名字的就顯示那個名字），沒有標題的（agy 的對話、比較舊的 Claude Code 對話）顯示你在那個對話最後說的一句話（前 20 字），後面是時間，接著是「開新對話」和其他較舊的對話；Claude Code 最後還有「從 Claude 的對話清單挑…」。對話是從 agy 和 Claude Code 自己存在這台電腦上的檔案讀的（唯讀，不複製、不上傳）。正在用的 Claude Code 對話即使是在別的資料夾開的也會列出，選了會回到它當初開的資料夾接上；接舊對話就不用再讀一次 STATE.md。
- **登入模型**：走到出生點右下的控制台按 Enter 或點它，或按 `M` 選「串接模型」，打開「模型帳號」視窗。它列出 Claude（Claude Code）、Gemini（agy）、ChatGPT（Codex）、Grok 四家有沒有安裝、有沒有登入；選一家按 Enter，確認後辦公室開新的終端機跑官方指令（`claude auth login`、`agy`、`codex login`、`grok login`，登出也一樣），登入在終端機和瀏覽器完成，辦公室不碰帳號密碼、權杖或憑證檔，也不記 email 或組織名稱。Codex 沒裝時，確認後開終端機跑 `npm install -g @openai/codex`。視窗開著時每 5 秒重新檢查一次（不花額度，一次只跑一個指令）。第一次用、還沒從選單選過主控時，辦公室照 Claude Code → agy → Codex 的順序，把第一個已登入的當主控顯示（只顯示，不開終端機）。
- **ChatGPT（Codex）當主控**：Codex 裝好後，切換選單在 Claude Code 四列之後多一列「ChatGPT · Codex（預設模型）」，←→ 選強度（Low～XHigh，用 `-c model_reasoning_effort=`），第二步選「開新對話（讀 STATE.md）」或「從 Codex 的對話清單挑…」（`codex resume`）。上次檢查是未登入時，這列先照上次的結果寫「（未登入）」，選單不用等，同時在背景再查一次，登入了就把這列改回來；仍然是未登入時按 Enter 只會提醒你先登入。主控桌會變成 Tobi，額度改看 Codex 的（讀 `~/.codex/sessions` 裡最新的紀錄，每 15 秒看一次、檔案沒變就不重讀，超過一天沒更新就顯示灰色；付費方案看 5 小時和每週兩個額度，免費方案只有每月的額度，分工板寫「Codex 每月 N%」）。用模型 hook 設定裝好 Codex hook（見下面「接上 Codex」）之後，主控桌會跟著 Codex 工作、等你核准或一輪做完時走過來找你；還沒收到過 Codex 的事件時，點主控桌的卡片會提醒你：還沒裝 hook 就去模型 hook 設定裝，裝好了就到 Codex 輸入 `/hooks` 信任它。分工板的分析、一般審查、高風險審查、大量讀檔可以選「Codex（唯讀）」（`codex exec -s read-only`），Codex 沒裝、或上次檢查是未登入時，選項會變灰並寫出原因，仍然可以選。
- **Opus 額度用完時改用 agy Opus**：Koru 會走過來說「額度用完了，可以改用 agy Opus」。點右下角的通知條、點 Windows 通知，或按 `M`，切換選單都會直接選好 agy Opus，選好對話再按 Enter 才會真的切換。
- **閒置**：沒事做 20 秒後，角色會在座位上打瞌睡，或走到茶水間。有新工作時會回到座位。
- **子代理**：每個子代理都是自己的角色，長相照它用的模型（Sonnet 是 Melo、Haiku 是 Lumi、Fable 是 Vela、Opus 是 Koru），從門口進來坐客座（滿了就在旁邊等），坐下後桌上的螢幕才會亮。做完後先來跟你說「做完了！」，再從門口離開。客座和等候位都坐滿時，門口會出現「+N」（還有 N 個沒畫出來）；點門口（會先走過去），或站在門口旁按 Enter，可以打開子代理清單，看每個子代理的名字、模型、類型、工作、專案和跑了多久（↑↓ 捲動，Esc 關閉）。
- **一個專案一個房間**：每個專案有自己的房間，各自有 Koru、子代理和 Grok 的顏色，兩個專案的工作不會擠在同一張桌子。畫面上方的分頁一個專案一個（只寫資料夾名稱；兩個不同位置、名稱一樣的資料夾是兩個房間，分頁會在名稱後面加上它所在的資料夾，例如 `app（work）`），目前的房間會亮起來；點分頁或按數字鍵 1～9 換房間（有視窗開著時不換：點分頁只會關掉視窗），換過去時你站在同一格（那格有人坐就站到最近的空格），視窗標題變成「Pixel Office: <專案>」。回到去過的房間時，每個角色都在你離開時的位置（在茶水間的還在茶水間，走到一半的接著走），不會全部回到座位；第一次進的房間大家都在座位上。只有開著的專案、和你釘選的專案才有分頁；沒釘選的專案安靜 5 分鐘後分頁會自己收起來。一個 Claude Code 工作階段一直待在它第一個事件的房間，之後 `cd` 到子資料夾、或子代理在 worktree 裡工作，都還算原來的專案。雙擊開的是最後一個所在的釘選房間。
- **加專案（＋）**：點分頁最右邊的「＋」選一個資料夾：新的專案會開一個釘選的房間、切過去，並在那裡開新的終端機。終端機只把 CLI 打開、不送接手的提示，等你自己打字才開始：這個專案自己記過主控（`controller.json` 的 `projects`），而且通過切換選單同樣的檢查（agy 的模型在 agy 的清單裡、Codex 有裝且上次檢查不是未登入）時開那個主控，否則開一般的 `claude`，什麼都不記。已經釘選的專案只會切過去；只是因為有工作才出現的房間會改成釘選在你選的資料夾，兩種都不開終端機。按取消什麼都不變。釘選的房間最多 8 個，記在 `launcher.json`，下次打開還在。分頁上的「✕」可以取消釘選（只有沒在用、也不是目前的房間才有）。
- **終端機分頁分得出專案**：辦公室開的終端機（切換模型、「＋」、雙擊開啟）在 Windows Terminal 的分頁上固定寫專案名稱，分頁顏色和辦公室上方那個房間分頁前面的色塊一樣，同時開好幾個專案也分得出來。Claude Code 不會再把這些分頁換成對話話題（話題改在切換選單看），標題前面表示工作中的符號也不會出現。你自己開的終端機不受影響。沒有 Windows Terminal 時開的是一般主控台視窗，標題沒辦法固定。
- **別的房間找你**：別的房間的角色要找你時，Windows 通知的標題會寫專案名稱，右下角的通知條寫「<專案>：<角色> 找你 → 點這裡切過去」，那個房間的分頁出現紅色「!」。點通知條、通知或分頁就會切過去，角色再走過來，分頁上的「!」也跟著消失；之後那個房間又有角色在等你時，才會再出現。額度快用完、分工板到期、額度恢復這類不屬於專案的通知，一樣出現在目前的房間。「AI 找我」的紀錄列出所有房間的。
- **各房間自己的設定**：主控（Claude Code、agy 或 Codex）每個專案各記一份（`controller.json` 的 `projects`），切換選單、對話清單和新終端機都用目前房間的專案；Grok 的顏色和分工板上暫停的選項看目前房間自己的 `.ai/STATE.md`。額度、更新、分工板的規則檔、模型帳號和模型 hook 設定則是全部房間共用。畫面上不會出現完整路徑或 STATE.md 的其他內容。
- **已知限制**：同一個資料夾如果用不同的路徑打開（例如透過 junction 連結，或用 `subst` 指定的磁碟代號），會被當成兩個房間。
- **自動更新**：開啟時（之後每 6 小時）到 GitHub Releases 看有沒有新版本。有的話，右下角出現「有新版本 x.y.z，點這裡更新」，辦公室門口左邊會出現一個發光的「新版本」禮物箱。點通知條、點箱子（會先走過去），或走到箱子旁按 Enter，就會下載、安裝到原本的資料夾並重新開啟，不會問任何資料夾。沒網路時不打擾你；下載失敗時通知條會說原因，再點一次可以重試；按 ✕ 可以關掉通知條（箱子還在）。
- **分工板**：從出生點往上走到牆上的白板，按 Enter 或點它，就能選多模型分工裡每個席位由誰做（階段 1 分析、一般審查、高風險審查、Google 研究、X 研究、大量讀檔），預設的選項後面寫「（推薦）」，每個選項旁邊顯示它那組的每週剩餘額度；額度用完的選項會變灰並寫出恢復時間（仍然可以選）。有三個內建模板（標準分工、只用 Claude、省額度），按 S 可以把目前的選擇存成「自訂 N」。按 Enter 寫入後，辦公室會產生 `~/.claude/rules/pixel-office-workflow.md`，之後開的 Claude Code session 都照它做（已經開著的 session 要請它重讀這個檔）。寫入時可以設期限到 Gemini 或 agy Claude 的每週額度重置，或 Codex 的額度重置（免費方案是每月）：時間到時 Koru 會走過來說「暫行分工到期，點這裡改回標準分工」，點了打開分工板、按一次 Enter 就改回來。最下面的「停用」會刪掉規則檔，之後的 session 回到照 CLAUDE.md 做。某一組的每週額度用完或低於 10% 時，辦公室會記住它的重置時間，時間到了 Prizu（Gemini）或主控桌（Claude、Codex）會走過來通知；Codex 免費方案寫「Codex 每月額度恢復了」。
- **自動驗證**：verify skill 會實際開起像素視窗、照劇本操作，證明上面這些功能都正常，一共 17 個劇本。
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
需要：Windows 10／11、Node.js 26（腳本直接用 `node` 執行 `.ts` 檔；開發時用 v26.12）、Windows Terminal，以及已登入的 Claude Code。agy 和 Grok 只有分工板選到它們時才需要。

```sh
npm install
npm run launch   # 開上次的專案（第一次會問資料夾），在 Windows Terminal 開 Claude Code，同時開像素視窗
npm start        # 只開像素視窗（要先 npm run build）
npm test         # 單元測試
npm run e2e      # 建置後跑 Playwright 端對端測試（兩個測試檔同時跑，約 5 分鐘）
npm run verify:all   # 用驗證 skill 的 17 個劇本操作真的視窗（要先 npm run build，約 4 分鐘）
npm run tutorial-shots   # 介面改了之後，重拍新手教學的圖（建置後用示範資料在隔離模式截圖，寫到 assets/tutorial/）
```
`npm run launch -- --project <資料夾>` 指定專案資料夾，它的房間會釘選並成為目前的房間。上次的房間和釘選的房間記在 Electron userData 的 `launcher.json`（`lastProject` 和 `projects`），沒給 `--project` 時就開上次的房間，只有第一次（或那個資料夾不見了）才會跳出選資料夾的對話框。

## 安裝版（Windows）
```sh
npm run dist           # 先跑隱私掃描，再產出 release/Pixel-Office-Setup-<版本>.exe、.blockmap 和 latest.yml（不上傳）
npm run pack           # 只產出 release/win-unpacked（不包成安裝檔），測試用
npm run e2e:packaged   # 打包後，對 release/win-unpacked 跑安裝版的端對端測試
npm run privacy-scan   # 只跑發布前的隱私掃描
node scripts/release.ts             # 發布前檢查（dry run，不上傳）
node scripts/release.ts --confirm   # 真的發布到 GitHub Releases
```
- **安裝檔**：裝在你自己的帳號下（不需要管理員），會建立開始功能表和桌面捷徑。第一次雙擊時選專案資料夾，會開 Windows Terminal 跑 `claude`，同時開像素辦公室；之後雙擊就直接開上次的專案。第一次選資料夾時按「取消」就什麼都不開。要加別的專案，點辦公室上方分頁右邊的「＋」。
- **更新**：新版本由 App 自己更新（見上面的「自動更新」），會裝回原本的資料夾，hook 的路徑不變。從 0.1.0 升級時，0.1.0 還沒有更新功能，要手動執行一次 0.2.0 的安裝檔：選資料夾那一頁會預填原本的資料夾，保留它直接按下一步即可。更新時遇到問題，看 `%APPDATA%\claude-pixel-office\updater.log`。
- **沒有程式碼簽章**：第一次執行時，Windows SmartScreen 可能顯示「無法辨識的應用程式」，按「其他資訊」→「仍要執行」。自動更新不驗證簽章，改用 `latest.yml` 裡的 sha512 確認下載的檔案完整。
- **發布新版**：先把 `package.json` 的版本號加一，commit 並 push 到 `origin/main`，再執行 `node scripts/release.ts`。它會檢查工作區乾淨、`gh` 登入的帳號就是 `electron-builder.yml` 的 `publish.owner`、版本比 GitHub 上最新的大，接著跑 `npm run dist`（含隱私掃描）和 `npm run verify:all`（17 個劇本都要過），最後確認三個檔案都在。檢查都通過後，加 `--confirm` 才會用 `gh release create` 上傳。要用哪個 `gh` 帳號，由呼叫的人用 `GH_CONFIG_DIR` 環境變數指定。
- **自動檢查（GitHub Actions）**：每次 push 到 main 或開 PR，GitHub 會在 Windows 上建置、跑單元測試和隱私掃描（`.github/workflows/ci.yml`）。端對端測試要開真的視窗，留在本機跑；個人禁用字清單只在本機，雲端那次少檢查這一項。
- **隱私掃描**：檢查要發布的檔案裡有沒有你的家目錄路徑、真實 email、金鑰樣式的字串，也檢查 commit 身分是否都是 GitHub 的 noreply 信箱。工作帳號之類不能出現的字，寫在 repo 根目錄的 `.privacy-denylist.txt`（一行一個，已被 gitignore，不會上傳），或設環境變數 `PIXEL_OFFICE_PRIVACY_DENYLIST`（逗號分隔）。全域 git 設定的 email 如果不是 noreply，會自動加進去。

## 模型 hook 設定（安裝版）
安裝版第一次開啟時會跳出「模型 hook 設定」視窗，幫你接上四樣東西；之後隨時可以按 M，選「模型 hook 設定」打開它：
- **Claude Code hook**：在 `~/.claude/settings.json` 的 9 個事件各加一個執行 `Pixel Office.exe --hook` 的 hook（下面「接上 Claude Code」的片段）。
- **Claude Code 狀態列**：辦公室靠狀態列拿到 Opus 的額度。沒有狀態列就裝辦公室的（顯示模型和兩個額度視窗，例如 `Opus 5.5 | 5h 24% | 7d 41%`）；已經有自己的狀態列，就把它包起來：照樣執行你原本的指令、原樣顯示它的輸出和結束碼，同時把額度寫到 `~/.claude/statusline-state.json`。你的狀態列寫過這個檔案的話（辦公室看到它在最近一天內更新過一次，就記在 `setup.json`），預設不改。辦公室自己的狀態列寫的檔案帶有 `"writer": "pixel-office"`，不算你的狀態列寫的。`statusLine.command` 是空字串時算沒有狀態列，裝辦公室的，`padding` 等其他欄位留著。
- **agy hook**：在 `~/.gemini/config/hooks.json` 放進 `"pixel-office"` 區塊（下面「接上 agy」的片段）。沒有 `~/.gemini` 資料夾就不能勾。區塊已經在的話，只看裡面 hook 的 `command` 是不是指向現在的位置；重寫時只換 `command`，`"enabled"`、`timeout`、`matcher` 照留。你設了 `"enabled": false` 的話，顯示「停用」，預設不勾；勾了也只換路徑，仍然停用。
- **Codex hook**：在 Codex 的 `hooks.json`（`~/.codex/hooks.json`；設了 `CODEX_HOME` 就是那個資料夾的 `hooks.json`，視窗上寫成 `$CODEX_HOME\hooks.json`）的 9 個事件各加一個 hook，並在辦公室的資料夾放一個轉接檔 `pixel-office-codex-hook.cmd`（見下面「接上 Codex」）。沒有 `~/.codex` 資料夾就不能勾。寫好之後要到 Codex 裡輸入 `/hooks`，把 Pixel Office 的 hook 設成信任：Codex 規定新的 hook 要先信任才會執行，辦公室不會替你信任，也不會改 `config.toml`。

規則：
- 每次寫入都要你確認兩次：勾好之後按 Enter，視窗先列出要改的檔案，再按一次 Enter 才寫入。辦公室不會自己寫。
- 寫入前在同一個資料夾備份原檔（`settings.json.pixel-office-backup-<日期>-<時間>`），寫入用暫存檔加改名，不會留下寫一半的檔案。寫入前會再讀一次原檔，剛好被 Claude Code 改了就重算一次，還是不一樣就放棄並告訴你。
- 只動辦公室自己的項目：指向任何資料夾的 `Pixel Office.exe --hook`、辦公室寫的狀態列指令、`"pixel-office"` 區塊、Codex 裡執行任何 `pixel-office-codex-hook.cmd` 或 `--hook --codex` 的 hook。其他 hook 和其他設定的內容都保留，但檔案會整理成標準 JSON 寫回：鍵的順序、縮排寬度、CRLF 和 BOM 照原檔，手排的對齊和空行不會留下（原檔有備份）。拿掉時，只剩空陣列的事件（例如 `"Notification": []`）會一起拿掉。重複按不會重複加。原始碼版的 `node … pixel-hook.js` hook 不算辦公室的，不會被改。
- `settings.json` 是捷徑（symlink）的話，捷徑留著，改的是它指向的檔案；備份放在捷徑旁邊。是硬連結（同一個檔案有兩個名字）的話不寫，視窗會說明原因，請照下面的手動步驟設定。
- 設定和現在的安裝不一致時（搬了安裝資料夾、裝了或移除 Git Bash、agy 區塊少了某個事件），那一項顯示「和現在的安裝不一致」，視窗會再跳出來一次，寫入時就地換成現在的寫法。
- 看不懂的地方不會寫，視窗會寫出原因：整個檔案不是 JSON 時三項都不寫；`hooks` 的形狀不對時只有 hook 那一項不寫，狀態列照樣可以寫；`statusLine` 沒有 `command` 字串時只有狀態列那一項不寫。
- 安裝資料夾的路徑有某個設定放不進去的字元時（Git Bash 的 `"`、`$`、`` ` ``、`\`，PowerShell 的 `'` 和彎引號，agy 的 `"` 和 `%`），那一項會寫出是哪些字元、哪個設定放不進去，不能勾；請把辦公室裝到別的資料夾。
- 按「以後再說」或 Esc 關掉之後，辦公室記下當時的狀態（`%APPDATA%\claude-pixel-office\setup.json`），狀態沒變就不再自己跳出來。會讓它自己跳出來的只有：hook 沒裝或和現在的安裝不一致（Codex 只在有裝 Codex 時算）、沒有狀態列、辦公室的狀態列和現在的安裝不一致；你自己的狀態列不會。更新到有 Codex 這一項的版本後，有需要設定的項目時視窗會再跳一次。
- 「全部拿掉」把辦公室的項目全部拿掉（包括 `pixel-office-codex-hook.cmd`），包起來的狀態列換回原本的指令。安裝資料夾或 shell 換過、現在的路徑寫不進去時，也一樣拿得掉。
- **從原始碼執行時不提供模型 hook 設定**（會把真的設定指向開發中的資料夾），請照下面的手動步驟。測試用的隔離模式（`PIXEL_OFFICE_DATA_DIR`）改寫 `<data dir>/home/.claude/settings.json`、`<data dir>/home/.gemini/config/hooks.json` 和 `<data dir>/home/.codex/hooks.json`（不看 `CODEX_HOME`），轉接檔寫在 `<data dir>/pixel-office-codex-hook.cmd`，不碰真的檔案。

狀態列指令的寫法（Claude Code 把 `statusLine.command` 交給 shell：有 Git Bash 就用 Git Bash，沒有就用 PowerShell。模型 hook 設定照同樣的規則挑寫法，`settings.json` 裡 `env.CLAUDE_CODE_GIT_BASH_PATH` 指定的 Git Bash 也算，確認那一步會寫出「狀態列會用 Git Bash／PowerShell 執行」）：
- Git Bash：`ELECTRON_RUN_AS_NODE=1 "C:/…/Pixel Office.exe" "C:/…/resources/app.asar/dist-electron/hook/pixel-statusline.js"`，路徑用正斜線（Git Bash 會吃掉沒加引號的反斜線）。
- PowerShell：`$env:ELECTRON_RUN_AS_NODE=1; & 'C:/…/Pixel Office.exe' 'C:/…/pixel-statusline.js'`。
- 包起來時後面加 `--shell <bash|powershell> --wrap <base64>`：base64 是原本的指令，兩種 shell 都不會改到它，拿掉時就用它還原。
- 為什麼用 `ELECTRON_RUN_AS_NODE`：用 Electron 模式啟動的 exe 在任何程式碼執行前就會先輸出一個換行（實測 Electron 45），狀態列第一行會變成空白；node 模式不會，而且比較快（實測約 40 ms）。
- 我們的狀態列只輸出 ASCII：PowerShell 會用主控台的字碼頁重新解讀外部程式的輸出，中文可能變亂碼。
- 包起來的狀態列超過 4.5 秒還沒結束，辦公室會結束它和它開的所有程式（`taskkill /T`）。你的狀態列自己已經結束、只是留了背景程式佔著輸出時，辦公室直接用目前收到的內容，不結束任何程式。已知限制：Claude Code 自己取消一次還在跑的更新時，只會結束辦公室的程式，你的狀態列開的程式要等它自己結束。
- 已知限制：包起來的狀態列執行時，`Pixel Office.exe` 會跟著跑到你的狀態列結束為止（最多 5 秒）。剛好在這時候自動更新的話，安裝程式會強制結束它；最壞情況這次更新會放棄，下次開啟時再更新一次即可。

解除安裝：移除程式時，安裝程式會問你要不要一起拿掉 Claude Code、agy 和 Codex 設定裡辦公室的項目（`Pixel Office.exe --unsetup`，一樣先備份）。自動更新和靜默解除安裝時不問、也不拿掉。只會清執行解除安裝的那個使用者的設定（用別的管理員帳號提權時，清的是那個帳號的）。沒拿掉時（包括設定檔讀不到，例如被別的程式鎖住）會跳訊息，請照下面的手動步驟自己拿掉。

## 接上 Claude Code（hook，手動安裝）
**用安裝版的話**：建議用上面的模型 hook 設定。要手動的話，每次開啟安裝版都會把設定片段寫到 `%APPDATA%\claude-pixel-office\hook-snippet.json`，裡面填好安裝版 `Pixel Office.exe` 的路徑（以 `--hook` 模式執行，不需要另外裝 Node）。照下面第 2、3 步把它合併進 Claude Code 的設定即可。以下是從原始碼執行時的做法。

像素視窗靠 Claude Code 的 hook 得知各模型在做什麼。hook 是一支很小的 Node 腳本（`dist-electron/hook/pixel-hook.js`）：
- 每個事件把 hook 資料遮罩後（金鑰、prompt、家目錄路徑），附加一行到辦公室的 `events.jsonl`。Bash 指令本身不記；`agy -p` 只留下 `--model` 寫的模型 id（`delegate_model`，例如 `gemini-4-carbon-high`，只收 `gemini-…`／`claude-…` 這種形狀、48 字以內），用來決定角色的樣子。
- 設成 `async`，Claude Code 不會等它；視窗沒開也不會報錯，事件會在下次開視窗時重播。
- 任何錯誤都安靜地結束，不會干擾 Claude Code。

從原始碼執行時，辦公室不會改 Claude Code 的設定檔。安裝步驟：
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
- hook 不會拖住 CLI：安裝版的 `--hook` 只載入 hook 自己的程式（不載入辦公室），每次約 0.06 秒（之前約 0.075 秒）；等輸入和等檔案鎖加起來最多 0.2 秒，超過就放棄這一筆，一律 exit 0、不輸出任何東西。Claude Code、agy、Codex 的 hook 都一樣。
  - 取捨：0.2 秒從 hook 啟動算起，是硬上限。CLI 到那時還沒把內容送完，這一筆事件就不記（以前會一直等到 CLI 自己的 5 秒上限）；內容已經完整、只是 CLI 沒關閉輸入時，事件照記。實測 10 MB 的內容約 0.006 秒讀完，正常情況碰不到上限。
- CLI 改版時看得出來：hook 或狀態列收到讀不懂的內容時，會在事件檔旁邊的 `drift.jsonl` 記一行，`--doctor` 最後一段 `cli-format` 會列出最近 7 天的記錄；沒有就是 `[ok]`，有就是 `[warn]`（算一個警告）。
  - 會記的情況：不是 JSON、沒有事件名稱、辦公室沒登記的事件、少了辦公室要讀的欄位、等不到完整輸入（這筆事件丟掉）、內容完整但 CLI 沒關閉輸入（事件照記，但 hook 每次都等滿 0.2 秒）。
  - 記什麼：CLI 是哪一家、事件名稱、少的欄位、內容裡有哪些欄位名稱、內容自帶的版本字串。欄位裡的值一律不記；事件名稱和版本字串只收英數字的短字串（事件名稱最多 40 字、版本最多 24 字），其他寫成 `?` 或不記，所以路徑、提示、指令、金鑰、工作階段 ID 都不會進檔案。
  - 同一件事（同一家、同一種情況、同一個事件和欄位）一小時只記一行，所以 `--doctor` 的次數是「有幾個小時遇到」，不是遇到幾次。
  - 檔案到 64 KB 時改名成 `drift.old.jsonl`（蓋掉上一份）再重新開始，兩個檔案合計不超過約 128 KB；改名做不到時就不再寫入。
- 移動 repo 資料夾或換 node 之後，重新產生片段並替換。安裝版換了安裝資料夾的話，開一次新的安裝版，再用新的 `hook-snippet.json` 替換。
- 解除安裝：從設定檔刪掉這 9 個事件裡指向 `pixel-hook.js`（原始碼版）或 `Pixel Office.exe` 加 `--hook`（安裝版）的項目。安裝版的解除安裝程式會問你要不要自動拿掉；手動裝的話，移除安裝版之前先刪，否則 Claude Code 每個事件都會找不到程式（不會擋住 Claude Code，但會一直失敗）。用過分工板的話，先在分工板選「停用」，或手動刪掉 `~/.claude/rules/pixel-office-workflow.md`；這個檔案不會隨解除安裝刪掉，留著的話 Claude Code 會繼續照它分工。

## 接上 agy（Gemini，hook，手動安裝）
同一支 hook 也讀得懂 agy（Antigravity CLI，實測 1.5.27）的 hook。接上之後，agy 自己在做的那一步（例如「讀檔案」、agy 寫的指令說明）會出現在角色的卡片和桌上螢幕：
- Claude Code 裡用 `agy -p` 指派的工作：開始和結束仍照 Claude Code 的事件，agy 的 hook 只補上 Neon（或 Hydrogen）目前在做哪一步。
- 用辦公室的模型切換開的 agy（主控）：算在主控的座位，回合結束時等你回覆。辦公室開 agy 時會在那個 agy 執行期間設 `PIXEL_OFFICE_AGY_ROLE=controller`（agy 結束就拿掉，之後在同一個視窗打 `claude` 不會帶到），hook 照這個標記判斷，所以算在誰身上看的是那一行自己的標記，不是看辦公室現在的主控。agy 沒有結束工作階段的事件，所以 agy 留下的「等你回覆」不會擋住任何人：新的 agy 對話或 Claude Code 一開始工作就接手座位；切回 Claude Code 時也會清掉。主控自己在工作時跑的 `agy -p`（一分鐘內冒出來的另一個帶標記的對話）算在 Neon，它結束不算主控的回合結束。
- 你自己開的 agy（沒有這個標記）：算在 Neon（模型名稱有 hydrogen 就是 Hydrogen），做完會像委派完成一樣來找你。那隻角色正在做 Claude 指派的工作或另一個 agy 對話時，不會被搶走。
- agy 的子代理在同一份事件裡：它的工具步驟算在同一隻角色身上，它自己的開始和結束不算。
- hook 只挑需要的欄位記錄：不記 prompt、工具輸出、檔案內容、指令本身和對話紀錄的路徑。（Claude Code 那邊的 `agy -p` 指令也一樣，只留下 `--model` 的模型 id，見上一節。）

安裝版建議用上面的模型 hook 設定。手動安裝步驟：
1. 取得 `hooks.json` 的內容：
   - 安裝版：每次開啟都會寫 `%APPDATA%\claude-pixel-office\agy-hook-snippet.json`，裡面填好 `Pixel Office.exe` 的路徑。
   - 原始碼版：`npm run -s hook-snippet -- --agy`。
2. 放進 `~/.gemini/config/hooks.json`（全域）。檔案還不存在就直接用這份內容；已經有的話，把 `"pixel-office"` 這一段加進最外層的物件，不要覆蓋其他段落。
3. 重新開 agy。

說明：
- 只掛 4 個事件：PreInvocation、PreToolUse、PostToolUse（`"matcher": "*"`）、Stop，`"timeout": 5`。agy 會等 hook 跑完（每次約 0.06 秒，最多等 0.2 秒就放棄），所以沒用到的事件不掛。
- agy 的 `"command"` 是一整行指令，agy 用 `cmd /s /c "<那一行>"` 執行（實測）。所以程式路徑和每個參數都用雙引號包起來，路徑有空格或 `&`、`(`、`)` 也能執行。cmd 沒辦法處理路徑裡的 `"` 和 `%`：安裝資料夾的路徑有這兩個字元時，安裝版不寫 `agy-hook-snippet.json`（只留一行警告），原始碼版的 `hook-snippet -- --agy` 會印出錯誤。
- 你自己開的 agy 每次 `agy -p` 都是新的對話，結束（Stop）時就從專案列的工作階段數拿掉，下一個事件再加回來。主控的回合結束不拿掉（主控座位還在等那個對話）。
- hook 不輸出任何東西、永遠正常結束，不會影響 agy 的權限判斷。
- 解除安裝：刪掉 `hooks.json` 裡的 `"pixel-office"` 段落（或設 `"enabled": false`）。安裝版的解除安裝程式會問你要不要自動拿掉；手動裝的話，移除安裝版之前先刪。

## 接上 Codex（ChatGPT，hook，用模型 hook 設定）
Codex 當主控時，辦公室靠 Codex 自己的 hook 知道它在做什麼。只能用模型 hook 設定裝（沒有手動片段）：
- 模型 hook 設定在辦公室的資料夾（`%APPDATA%\claude-pixel-office`）寫一個 `pixel-office-codex-hook.cmd`，內容只有一行 `@"<安裝資料夾>\Pixel Office.exe" --hook --codex`。Codex 的 hook 指令直接寫這個檔案的路徑、不加引號：Codex 的文件沒寫在 Windows 用哪個 shell 執行，不加引號的路徑在 cmd 和 PowerShell 都能跑（安裝版的測試兩種都跑過）。所以辦公室資料夾的路徑只能有磁碟代號、`\`、英文字母、數字、`.`、`_`、`-` 和中文這類文字（命令列用 UTF-16 傳給 cmd 和 PowerShell）；有空格或其他符號（例如 `'`、`$`、`;`、`,`、`=`、`` ` ``、`{`、`}`、`(`、`)`、`%`、`!`、`&`）時裝不了，視窗會寫出原因。cmd 用系統的 OEM 字碼頁讀 `.cmd` 檔，所以安裝資料夾的路徑有非英文的字元、或有 `"`、`%` 時，轉接檔也寫不進去：請把 Pixel Office 裝到路徑只有英文字母和數字的資料夾。
- 掛 9 個事件：SessionStart、UserPromptSubmit、PreToolUse、PostToolUse、PermissionRequest（這三個加 `"matcher": ".*"`）、Stop、SubagentStart、SubagentStop 都是 `"async": true`、`"timeout": 5`；SessionEnd 不能非同步，用 `"timeout": 3`。
- 寫好之後到 Codex 裡輸入 `/hooks`，把 Pixel Office 的 hook 設成信任。沒信任之前 Codex 不會執行它。
- 主控桌：送出訊息時開始工作（思考中），跑指令、改檔案（`apply_patch`）時寫出在做什麼；等你核准（PermissionRequest）時走過來找你；一輪做完（Stop）時像 Opus 做完一樣走過來說「找你！」；Codex 開的子代理到門口，做完離開；SessionEnd 時結束工作階段。
- 隱私：只挑固定的欄位記錄，不記 prompt、回覆、工具的輸入內容和輸出、對話紀錄的路徑。從 Claude Code 裡跑的 Codex（環境變數 `CLAUDECODE=1`）不記錄，免得算到主控桌上。
- 已知限制：Codex 的子代理跑工具時，事件裡沒有子代理的 id，所以那些步驟算在主控桌上；Codex 的子代理樣子先用 Melo 的樣子。
- 手動拿掉：刪掉 `hooks.json` 裡執行 `pixel-office-codex-hook.cmd` 的項目，再刪掉 `%APPDATA%\claude-pixel-office\pixel-office-codex-hook.cmd`。用模型 hook 設定的「全部拿掉」時，`hooks.json` 寫不進去或讀不懂的話，轉接檔會留著（還有 hook 會執行它），視窗會寫出原因。

## License
- 程式碼：[MIT](LICENSE)。
- 美術（`assets/` 裡的像素圖）：[CC BY 4.0](assets/LICENSE)。
- 通知音效（`assets/sfx/find-me.wav`）：[MIT](LICENSE)，由 `scripts/build-sfx.ts` 用程式合成，沒有錄音素材。
