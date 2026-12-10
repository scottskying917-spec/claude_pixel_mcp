/**
 * The tutorial (12/10 第 7 點): one picture a page and at most two short lines under it, like a game's first steps.
 * The full manual stays in the file cabinet; the last page opens it. The pictures are screenshots of the office on demo
 * data that `scripts/tutorial-shots.ts` takes again whenever the office changes, into `assets/tutorial/`.
 */

export const TUTORIAL_PAGE_IDS = ['welcome', 'walking', 'status', 'find-me', 'rooms', 'switch', 'quota', 'board', 'console'] as const;
export type TutorialPageId = (typeof TUTORIAL_PAGE_IDS)[number];

/** Every picture's size in pixels; the window shows it at this size. */
export const TUTORIAL_IMAGE = { width: 480, height: 300 } as const;

export interface TutorialPage {
  id: TutorialPageId;
  title: string;
  /** What the picture shows, for its `alt`. */
  alt: string;
  /** One or two short lines under the picture. */
  lines: readonly [string] | readonly [string, string];
}

/** The picture of page `id`, under the app's assets: `tutorial/01-welcome.png`. */
export const tutorialImage = (id: TutorialPageId): string => `tutorial/${String(TUTORIAL_PAGE_IDS.indexOf(id) + 1).padStart(2, '0')}-${id}.png`;

const page = (id: TutorialPageId, title: string, alt: string, ...lines: [string] | [string, string]): TutorialPage => ({ id, title, alt, lines });

/** Every page in reading order. */
export const TUTORIAL_PAGES: readonly TutorialPage[] = [
  page('welcome', '歡迎', '整間辦公室：上面一排桌子坐著動物，下面是你', '這是你的 AI 辦公室，每隻動物是一個 AI 模型。', '誰在做事、還剩多少額度，看一眼就知道。'),
  page('walking', '走路', '人走向下方的終端機', '方向鍵走路，按住不放就一直走。', '用滑鼠點地板或東西，會走過去並打開它。'),
  page('status', '看誰在做事', '人站在一隻工作中的動物旁邊，旁邊出現它的資訊卡', '頭上有動畫是在工作，「!」是在等你。', '點角色或走到它旁邊，就看到它在做什麼。'),
  page('find-me', 'AI 找你', '一隻動物走到人面前說「找你！」，右下角出現通知', '做完了或要你核准時，角色會走過來找你。', '右下角和 Windows 通知也會提醒你。'),
  page('rooms', '專案分頁', '上方的分頁 alpha 和 beta，beta 上有紅色的「!」', '一個專案一間房，點上方分頁或按 1～9 換房間。', '別的房間有人找你時，分頁上會出現「!」。'),
  page('switch', '換主控', '切換主控選單，列出每個模型和強度', '按 M，選「切換模型」，再選模型和強度。', '辦公室會開新的終端機，接手目前的工作。'),
  page('quota', '額度', '桌上的額度條：一條黃色、一隻用完而變紅的動物', '每張桌子上的額度條，是還剩多少額度。', '變黃是剩不到 10%，變紅是用完了。'),
  page('board', '分工板', '分工板視窗：每種工作交給哪個模型', '走到上方的白板按 Enter，打開分工板。', '決定每種工作交給哪個模型。'),
  page('console', '控制台', '模型帳號視窗：每家模型有沒有安裝、有沒有登入', '控制台可以登入 Claude、Gemini、ChatGPT、Grok。', '按 M 選「模型 hook 設定」，辦公室就看得到 AI 在做什麼。'),
];
