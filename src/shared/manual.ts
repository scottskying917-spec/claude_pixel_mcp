/**
 * The manual in the file cabinet's 「使用說明」 tab (12/9 第 5 點): fixed text for the person using the office, built
 * here and nowhere else. It reads no file and asks main for nothing. The creatures' names come from the sprite manifest
 * through `nameOf`, so renaming a creature there renames it here too.
 */
import type { Look } from './types.ts';

export const MANUAL_CHAPTER_IDS = ['walking', 'objects', 'creatures', 'find-me', 'workflow-board', 'setup', 'faq'] as const;
export type ManualChapterId = (typeof MANUAL_CHAPTER_IDS)[number];

export interface ManualChapter {
  id: ManualChapterId;
  title: string;
  /** One line for the chapter list. */
  summary: string;
  /** Plain text, one paragraph or list item per line; the reader wraps it to the window. */
  body: string;
}

type Text = Omit<ManualChapter, 'id'>;
const text = (title: string, summary: string, ...body: string[]): Text => ({ title, summary, body: body.join('\n') });

/** Every chapter in reading order. `nameOf` gives a look's creature name from the manifest. */
export function manualChapters(nameOf: (look: Look) => string): ManualChapter[] {
  const [opus, neon, hydrogen, grok, sonnet, haiku, fable, carbon] = (['opus', 'neon', 'hydrogen', 'grok', 'sonnet', 'haiku', 'fable', 'carbon'] as const).map(nameOf);
  const chapters: Record<ManualChapterId, Text> = {
    walking: text(
      '怎麼走路',
      '方向鍵和滑鼠',
      '你是辦公室裡的人類角色，一開始站在下方門口的上面，白板在正上方的牆上。',
      '',
      '・方向鍵：走一格；按住不放就一直走。撞到牆、桌子或坐著的角色會停下來。',
      '・滑鼠左鍵點地板：角色會一格一格走過去。',
      '・點一樣東西（終端機、檔案圖示、檔案櫃、白板、禮物箱）：走到它旁邊，再打開它。',
      '・點一隻角色或它的桌子：走到它面前，看到它的資訊卡。',
      '・走到一半按方向鍵，就改用鍵盤走；再點別的地方，就改去那裡。走不到的地方點了沒有反應。',
      '・站在東西旁邊按 Enter 或空白鍵，也能打開它。',
      '',
      '有視窗開著時，方向鍵只會移動視窗裡的游標，點擊也沒有作用：先按 Esc 關掉視窗。',
      '辦公室視窗要在最前面，按鍵和點擊才有作用。',
    ),
    objects: text(
      '辦公室裡的東西',
      '每樣東西在哪裡、能做什麼',
      '・終端機（下方門口右邊地上的小電腦）：打開「切換主控」選單。每個模型一列：先是 Claude Code 的 Opus、Sonnet、Haiku、Fable，接著是 agy 列出的所有模型。↑↓ 選模型，←→ 選強度（Low 到 Max；Claude Code 從 Medium 開始，agy 從 High 開始，目前的主控從它現在的強度開始）。選單上顯示的模型和強度就是會用的：Claude Code 也一樣，會蓋過它自己設定的預設。按 Enter 之後再選要接哪個對話，辦公室會開一個新的終端機接手。在終端機旁按 Enter 或點終端機，會重新問一次 agy 有哪些模型；在哪裡都可以按 M 打開這個選單，5 分鐘內問過就用那份清單。模型多時清單會跟著游標捲動。選單最下面的「使用說明」會打開這份說明。',
      '',
      '・檔案圖示（右上角黃色的那格）：打開「AI 找我」紀錄，看誰來找過你。',
      '',
      '・檔案櫃（右上角）：看 Claude Code 的 CLAUDE.md、技能、外掛技能，和這份使用說明。只能看，不能改。←→ 換分頁，↑↓ 選擇，Enter 打開，Esc 回上一層。',
      '',
      '・白板（上方牆上）：打開分工板，決定多模型分工裡每個席位由誰做。',
      '',
      '・下方的門：子代理從這裡進出。同時跑的子代理多到客座和等候位坐不下（超過 8 個）時，門上會出現「+N」（N 是沒畫出來的數量）。點門，或站在門旁按 Enter，打開「子代理清單」：列出所有正在跑的子代理，各自的名字、模型、類型、在做什麼、哪個專案、做了多久。↑↓ 捲動，Esc 關閉。',
      '',
      '・禮物箱（下方門口左邊）：有新版本時才會出現，而且會發光。點它，或在旁邊按 Enter，就會下載、安裝並重新開啟。右下角也會出現通知條，點通知條一樣會更新。',
      '',
      '・上方的專案名稱：列出目前有工作的專案。點它可以選另一個資料夾，辦公室會換到那個專案重新開啟；按取消就什麼都不變。',
      '',
      '・左上角的茶水間：閒著的角色會走去那裡休息。',
    ),
    creatures: text(
      '角色和顏色',
      '每隻角色代表誰、顏色和螢幕亮光',
      '角色的樣子跟著它現在用的模型：同一家的模型是同一種動物、不同顏色。',
      `・Claude 是貓頭鷹：${opus}（Opus，橘色）、${sonnet}（Sonnet，薄荷綠）、${haiku}（Haiku，萊姆綠）、${fable}（Fable，寶藍）。`,
      `・Gemini 是蛇：${neon}（Neon，紅色）、${hydrogen}（Hydrogen，冰藍）、${carbon}（Carbon，黑色帶橘色的肚子和尾巴）。`,
      `・Grok 是 ${grok}（Grok，紫色）。`,
      '',
      '桌子從左到右，每張桌子算一個模型的工作和額度：',
      `・主控桌（一開始是 ${opus}）：Claude Code 的主控。它的樣子是你從切換選單最後選的 Claude Code 模型（沒選過就是 ${opus}）；主控換成 agy 的模型時，換成那個模型的樣子（Gemini 是蛇），額度也改看 agy 的，額度條左邊會出現 AGY 小標。`,
      `・${neon} 的桌子：Gemini 4 Neon。Claude 用 agy -p 交辦的工作算在它身上；接上 agy 的 hook（見「第一次設定」）之後，你自己開的 agy 也算在它身上（用 Hydrogen 模型的算在 ${hydrogen}）。用 Carbon 模型的工作也坐這張桌子，做的時候變成 ${carbon} 的樣子，做完變回 ${neon}。從切換主控選單開的 agy 是主控，算在主控桌。`,
      `・${hydrogen} 的桌子：Gemini Hydrogen（agy）。它和 ${neon} 共用 agy 的額度，所以顏色會一起變。`,
      `・${grok} 的桌子：Grok。Claude 用 grok -p 交辦的工作算在它身上。`,
      `・${sonnet} 的桌子：Sonnet。每個子代理也是一隻自己的角色，樣子照它真正用的模型（Fable 的子代理是 ${fable}、Haiku 的是 ${haiku}，還不知道模型時先當 ${sonnet}）：從門口進來坐客座，做完會來跟你說「做完了！」，再從門口離開。子代理都算 Sonnet 的額度。`,
      '',
      `桌子下面的小字：這張桌子在目前的分工裡負責哪些席位（分析、審查、高風險、Google、X、讀檔），照分工板寫入的分工；沒寫過或停用時照標準分工。主控桌開頭寫「主控」；子代理的席位寫在 ${sonnet} 的桌子下，括號裡是用的模型，例如「審查(Sonnet)」。寫不下時最多兩行，後面用「…」。分工板一寫入、停用或改回標準分工，小字就跟著變。`,
      '',
      '額度：每張桌子上有一條額度條，顯示還剩多少。',
      '・綠色：額度還夠。',
      '・黃色：剩不到 10%。只有額度條變黃，角色不變色，也不會來找你。',
      '・紅色：用完了。額度條變紅，角色也變成淡紅色，頭上倒數到重置的時間。',
      '・灰色：額度資料太舊，或讀不到。角色變灰，額度條的位置顯示「?」。',
      `・${grok} 的額度沒有百分比，平常不顯示額度條；用完時一樣會變紅。`,
      '',
      '角色在做什麼：',
      '・工作中會上下跳。頭上出現「!」，表示在等你回覆或核准。',
      '・桌上的螢幕照它在做的事發光：藍色是改檔案，橘色是跑指令，青色是讀檔或搜尋，紫色是交辦給別人，綠色是驗證，白色是其他工具。閒著時螢幕是暗的。',
      '・沒事做一陣子，角色會在座位上打瞌睡（頭上有 zzz），或走到茶水間。有新工作就回座位。',
      '・走到忙碌的角色面前，會跳出資訊卡：它在做什麼（用白話寫，不顯示指令）、哪個專案、做了多久、額度，和最近幾件事。面對閒著的角色時寫「閒置中」。',
      '・同時開好幾個專案時，忙碌的角色旁邊會標出它在做哪個專案。',
    ),
    'find-me': text(
      'AI 找我',
      '角色什麼時候會走過來找你',
      'AI 需要你的時候，角色會從座位走到你旁邊說話，說完大約 5 秒後走回座位。',
      '',
      `・「找你！」：有人等你核准、${opus} 做完一整件工作、${opus} 的額度用完，或分工板的期限到了、某一組的每週額度恢復了（見「分工板」）。這時也會跳出 Windows 通知、右下角出現通知條，並播放音效。點 Windows 通知會把辦公室帶到最前面。`,
      `・${opus} 做完後，頭上會留著「!」，等你回覆。`,
      '・「做完了！」：交辦出去的工作做完了（agy -p、grok -p、子代理）。這種不跳通知、不播音效。',
      `・主控是 Claude Code 而 ${opus} 的額度用完時，它會說「額度用完了，可以改用 agy Opus」。點右下角的通知條，或按 M，切換選單會直接選好 agy Opus；選好對話再按 Enter 才會真的切換。`,
      '',
      '紀錄：走到檔案圖示旁按 Enter，或點檔案圖示，可以看每一次是誰、哪個專案、發生什麼事，最新的在最上面。↑↓ 捲動，Esc 關閉。',
      '',
      '換通知音效：把 find-me-sound.wav（或 .mp3、.ogg，2 MB 以內）放進 %APPDATA%\\claude-pixel-office\\ 就好，不用重開。',
    ),
    'workflow-board': text(
      '分工板',
      '決定多模型分工裡每個席位由誰做',
      '分工板決定多模型分工裡每個席位由誰做：階段 1 分析、一般審查、高風險審查、Google 研究、X 研究、大量讀檔。',
      '',
      '・走到白板旁按 Enter，或點白板，打開分工板。',
      '・↑↓ 選席位，←→ 換選項。後面寫「（推薦）」的是預設。每個選項旁邊有它那組的每週剩餘額度；額度用完的選項會變灰，並寫出恢復時間（仍然可以選）。',
      '・模板：內建標準分工、只用 Claude、省額度三個。在模板那一列按 Enter，把它放進草稿；按 S 把目前的選擇存成「自訂 N」；在自訂模板上按 Delete 刪掉它。',
      `・期限：可以設到 Gemini 或 agy Claude 的每週額度重置。時間到時 ${opus} 會走過來提醒，點通知就會打開分工板，再按一次 Enter 就改回標準分工。`,
      '・按 Enter 寫入：辦公室會寫出 ~/.claude/rules/pixel-office-workflow.md，之後新開的 Claude Code 照它分工。已經開著的 Claude Code，要請它重讀這個檔案。',
      '・按 Esc 關閉；還沒寫入的變更會捨棄。',
      '・最下面的「停用」會刪掉這個檔案，之後回到照 CLAUDE.md 的分工。',
      `・某一組的每週額度用完或低於 10% 時，辦公室會記住它的重置時間，時間到了 ${neon}（Gemini）或 ${opus}（Claude）會走過來通知你。`,
      '・主控是 agy 時，agy 不讀這份分工。',
    ),
    setup: text(
      '第一次設定',
      '一鍵設定：接上 Claude Code 和 agy',
      '辦公室靠 Claude Code 和 agy 的 hook 知道每個模型在做什麼，靠 Claude Code 的狀態列知道 Opus 的額度。安裝版第一次開啟時會跳出「一鍵設定」，幫你寫好這些設定。',
      '',
      '・三個項目：Claude Code hook 和 Claude Code 狀態列（都寫在 ~/.claude/settings.json），以及 agy hook（寫在 ~/.gemini/config/hooks.json）。需要設定的會先勾好；沒裝 agy 的話，那一列不能勾。',
      '・↑↓ 選擇，空白鍵勾選或取消，Enter 執行。按「寫入勾選的項目」會先列出要改的檔案（有狀態列的話，也寫出它會用 Git Bash 還是 PowerShell 執行），再按一次 Enter 才會寫入；按 Esc 返回。',
      '・寫入前會先在同一個資料夾備份原檔（檔名後面加上 .pixel-office-backup- 和日期時間）。只加辦公室自己的設定，你的其他設定內容都保留，但檔案會整理成標準的 JSON 格式（原檔有備份）；拿掉時，只剩空清單的事件會一起拿掉。重複按也不會重複加。',
      '・狀態列：沒有狀態列的話，裝辦公室的（顯示模型和額度）。已經有自己的狀態列，辦公室會把它包起來：照樣顯示原本的內容，同時記錄額度。你的狀態列本來就會記錄額度的話，預設不改；你自己的狀態列也不會讓這個視窗自己跳出來。',
      '・agy 的 "pixel-office" 段落被你停用（"enabled": false）的話，預設不勾；勾了也只把路徑改成現在的位置，仍然停用。',
      '・寫完要重新開 Claude Code 和 agy 才會生效。',
      '・按「以後再說」或 Esc 關掉之後，它就不會再自己跳出來；之後狀況變了（例如搬了安裝資料夾），會再跳一次。隨時都可以按 M，選「一鍵設定」打開它。',
      '・「全部拿掉」會拿掉辦公室加的所有設定，狀態列換回你原本的。',
      '',
      '手動設定（備用）：',
      '1. 安裝版每次開啟都會把設定片段寫到 %APPDATA%\\claude-pixel-office\\hook-snippet.json 和 agy-hook-snippet.json，裡面已經填好這台電腦上的路徑。',
      '2. 把 hook-snippet.json 裡 "hooks" 的內容合併到 ~/.claude/settings.json。原本就有 "hooks" 的話，把每個事件的清單合在一起，不要整段蓋掉。',
      '3. 把 agy-hook-snippet.json 的 "pixel-office" 這一段加進 ~/.gemini/config/hooks.json 的最外層，不要蓋掉其他段落；檔案還不存在，就直接用這份內容。',
      '4. 重新開 Claude Code 和 agy。',
      '',
      '從原始碼執行時不提供一鍵設定：用 npm run -s hook-snippet 產生 Claude Code 的片段，用 npm run -s hook-snippet -- --agy 產生 agy 的片段。',
      '',
      'hook 記錄前會先遮掉金鑰、prompt 和你的家目錄路徑，也不記指令本身：agy -p 只留下 --model 寫的模型 id（例如 gemini-4-carbon-high），用來決定角色的樣子。辦公室沒開的時候，也不會擋住 Claude Code 或 agy。',
    ),
    faq: text(
      '常見問題',
      '角色不動、變灰、按鍵沒反應…',
      '問：角色都不動？',
      '答：先照「第一次設定」用一鍵設定接上 hook，並重新開 Claude Code。安裝版可以在 PowerShell 執行 & "<安裝資料夾>\\Pixel Office.exe" --doctor --out doctor.txt，再打開 doctor.txt，看每個資料來源是不是都正常。',
      '',
      '問：Opus 的額度一直是「?」？',
      '答：Claude Code 的狀態列要記錄額度：在一鍵設定勾選「Claude Code 狀態列」，再重新開 Claude Code。只有訂閱帳號、而且 Claude Code 回應過一次之後才有額度。',
      '',
      '問：角色變成灰色？',
      `答：它的額度資料太舊，或讀不到。例如 ${opus} 的資料超過 10 分鐘沒更新，就會變灰。`,
      '',
      '問：按方向鍵沒反應？',
      '答：辦公室視窗要在最前面。有視窗開著時，方向鍵只會動視窗裡的游標：按 Esc 關掉視窗再走。',
      '',
      '問：點了沒反應？',
      '答：有視窗開著時點擊沒有作用；點到牆，或走不到的地方，角色也不會動。',
      '',
      '問：辦公室會改我的設定嗎？',
      '答：辦公室不會自己去改。只有你在一鍵設定按兩次 Enter 確定時，才會改 ~/.claude/settings.json 和 ~/.gemini/config/hooks.json，改之前會先備份；只有你在分工板按 Enter 寫入時，才會寫 ~/.claude/rules/pixel-office-workflow.md，選「停用」會刪掉它。',
      '',
      '問：怎麼換專案？',
      '答：點畫面上方的專案名稱，選另一個資料夾。按取消就什麼都不變。',
      '',
      '問：Windows 說「無法辨識的應用程式」？',
      '答：安裝檔沒有程式碼簽章。按「其他資訊」，再按「仍要執行」。',
      '',
      '問：更新失敗？',
      '答：右下角的通知條會寫原因，再點一次可以重試。詳細紀錄在 %APPDATA%\\claude-pixel-office\\updater.log。',
      '',
      '問：要解除安裝？',
      '答：用過分工板的話，先在分工板選「停用」。然後在 Windows 的「應用程式」移除 Pixel Office：移除時會問你要不要一起拿掉 Claude Code 和 agy 設定裡辦公室的 hook 和狀態列（會先備份），選「是」，狀態列也會換回你原本的。只會清執行移除的那個使用者的設定；沒拿掉的話會跳訊息，請照「第一次設定」的手動步驟，自己從設定檔刪掉辦公室的項目。也可以先在一鍵設定按「全部拿掉」。',
    ),
  };
  return MANUAL_CHAPTER_IDS.map((id) => ({ id, ...chapters[id] }));
}
