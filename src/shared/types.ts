import type { AccountId, AccountAction, LoginState } from './accounts.ts';
import type { TutorialPageId } from './tutorial.ts';
import type { SetupItemId, SetupStatus } from './setup.ts';
import type { WorkflowBoardDump, WorkflowStatus } from './workflow.ts';

export const MODEL_IDS = ['opus', 'neon', 'hydrogen', 'grok', 'sonnet'] as const;
export type ModelId = (typeof MODEL_IDS)[number];

/**
 * What a creature looks like (12/9 第 3 點): the model it runs now, whatever desk it sits at. One vendor is one animal
 * in its own colours: Claude's owls, Gemini's snakes, Grok, and ChatGPT's Codex (第 4 點). Each fixed creature's own
 * model is a look too, and every look's sprite is `creature_<look>`.
 */
export const LOOKS = ['opus', 'sonnet', 'haiku', 'fable', 'neon', 'hydrogen', 'carbon', 'grok', 'codex'] as const;
export type Look = (typeof LOOKS)[number];

/** The creatures that take work through a Bash command (`agy -p`, `grok -p`). */
export const DELEGATE_MODELS = ['neon', 'hydrogen', 'grok'] as const;
export type DelegateModel = (typeof DELEGATE_MODELS)[number];

/** Order matches the spritesheet rows. */
export const FACINGS = ['down', 'left', 'right', 'up'] as const;
export type Facing = (typeof FACINGS)[number];

export const AGENT_STATES = ['idle', 'working', 'delegating', 'verifying', 'waiting_user', 'exhausted'] as const;
export type AgentState = (typeof AGENT_STATES)[number];
/** What a creature is doing, before an exhausted quota overrides it. */
export type ActivityState = Exclude<AgentState, 'exhausted'>;

/** The glow of the monitor on a creature's desk (M4 D2): `off` is dark, `white` is on with no tool group's colour. */
export const MONITOR_COLORS = ['off', 'blue', 'orange', 'cyan', 'purple', 'green', 'white'] as const;
export type MonitorColor = (typeof MONITOR_COLORS)[number];

/**
 * What an idle fixed creature does (M4 D5): nothing yet, dozing at its seat, walking to the pantry, standing there, or
 * walking back to its seat for new work.
 */
export const IDLE_MODES = ['none', 'dozing', 'to_pantry', 'at_pantry', 'returning'] as const;
export type IdleMode = (typeof IDLE_MODES)[number];

export interface Tile {
  x: number;
  y: number;
}

/**
 * A creature on screen, its `instanceId`: `model:<id>` for the five fixed creatures (Melo is `model:sonnet`, Sonnet
 * itself), `subagent:<agent_id>` for each subagent, which has its own creature (M4 D6). The renderer keys visits, idle
 * state and overlays by it.
 */
export type CreatureKey = `model:${ModelId}` | `subagent:${string}`;

// ---- Quota (plan 4.5) ----

/** `unmeasured`: a source with no percentage (Grok) that is not at its limit. `unknown`: missing or stale data. */
export type QuotaStatus = 'ok' | 'low' | 'exhausted' | 'unmeasured' | 'unknown';
export type QuotaWindow = '5h' | '7d' | 'weekly' | 'month' | 'state_md';

export const QUOTA_COLORS = ['normal', 'yellow', 'red', 'gray'] as const;
export type QuotaColor = (typeof QUOTA_COLORS)[number];

export const QUOTA_COLOR: Readonly<Record<QuotaStatus, QuotaColor>> = {
  ok: 'normal',
  low: 'yellow',
  exhausted: 'red',
  unmeasured: 'normal',
  unknown: 'gray',
};

export interface NormalizedQuota {
  status: QuotaStatus;
  /** 0..100, the tightest window. Null when unknown or unmeasured. */
  remainingPct: number | null;
  bottleneckWindow: QuotaWindow | null;
  /** UTC epoch ms of the bottleneck window's reset. */
  resetsAtEpochMs: number | null;
}


// ---- Model switch (M2.5) ----

/**
 * Who takes over the work: Claude Code, Codex (ChatGPT, 12/9 第 4 點), or agy running one of its `claude-*` or `gemini-*`
 * models. Parse with `parseControllerId`.
 */
export type ControllerId = 'claude' | 'codex' | `agy:${string}`;

/** One `claude-*` or `gemini-*` line of `agy models`, its id already through the whitelist. */
export interface AgyModelEntry {
  id: string;
  /** Plain text for display. */
  name: string;
}

/** A reasoning effort, lowest first: Claude Code's `--effort` levels, and the suffixes of agy's model ids. */
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];

/** Claude Code's `--model` aliases, in the menu's order (12/9). */
export const CLAUDE_MODELS = ['opus', 'sonnet', 'haiku', 'fable'] as const;
export type ClaudeModel = (typeof CLAUDE_MODELS)[number];

/**
 * How Claude Code starts on a switch (12/9 第 2 點 D1): `claude --model <model> --effort <effort>`. It travels beside the
 * controller `claude` and changes only the terminal command. Parse with `parseClaudeLaunch`.
 */
export interface ClaudeLaunch {
  model: ClaudeModel;
  effort: Effort;
}

/** Codex's `model_reasoning_effort` levels, lowest first (12/9 第 4 點). */
export const CODEX_EFFORTS = ['low', 'medium', 'high', 'xhigh'] as const;
export type CodexEffort = (typeof CODEX_EFFORTS)[number];

/**
 * How Codex starts on a switch: `codex -c model_reasoning_effort=<effort>`, on its own default model. It travels beside
 * the controller `codex`. Parse with `parseCodexLaunch`.
 */
export interface CodexLaunch {
  effort: CodexEffort;
}

/** What Enter on a menu row starts at one of its efforts. */
export interface ModelRowEffort {
  /** Null for an agy model listed without an effort, such as an Orchestrator. */
  effort: Effort | null;
  controller: ControllerId;
  /** Claude Code's model and effort; null for agy and Codex. */
  claude: ClaudeLaunch | null;
  /** Codex's effort; null for the others. */
  codex: CodexLaunch | null;
}

/** One model in the menu (D2): a Claude Code alias, or one agy model id minus its effort suffix. */
export interface ModelSwitchRow {
  /** `claude:<alias>` or `agy:<id minus the effort>`: what `state()` reports. */
  key: string;
  /**
   * Plain text for display, before the effort column: half-width characters only, so every row's effort lines up in
   * the menu's monospaced font (12/10 第 5 點). Wide text goes in `note`.
   */
  label: string;
  /** Shown after the effort, like 「（目前）」: 「（預設模型）」, 「（未登入）」. Empty for none. */
  note: string;
  /** Lowest effort first; one entry when there is nothing to choose. */
  efforts: ModelRowEffort[];
  /** The effort the cursor starts on (D4): the current one on the current row, else Medium for Claude Code and High for agy. */
  start: number;
  /** The controller runs this model. */
  current: boolean;
  /** Why Enter cannot start it now (Codex not logged in, 第 4 點); null when it can. Shown as the menu's error. */
  blocked: string | null;
}

export type AgyModelsSource = 'live' | 'cache' | 'fixture' | 'unavailable';

/** What the main process gives the renderer to draw the menu. */
export interface ModelSwitchMenuData {
  /** Claude Code's four aliases, Codex when it is installed, then agy's models (`buildModelRows`). */
  rows: ModelSwitchRow[];
  /** The bound folder's name only, never its full path; null when no project is bound. */
  projectName: string | null;
  modelsSource: AgyModelsSource;
  /** A short note when agy's list could not be read; null otherwise. */
  warning: string | null;
  /** Opus has run out under Claude Code: the cursor starts on agy's Opus (M5). From the same snapshot as `rows`. */
  preferAgyOpus: boolean;
  /**
   * Main ran `agy models` again, past its cache, and checked Codex's login again (12/10 第 9 點); isolated mode reads
   * its file again instead. Otherwise the list is main's last answer.
   */
  rescanned: boolean;
}

export type ModelSwitchResult = { ok: true; controller: ControllerId } | { ok: false; error: string };

/** The menu's first step (12/10 第 9 點), in order: the model step, then the accounts window, one-click setup and the manual. */
export const MENU_HOME_ITEMS = ['model', 'accounts', 'setup', 'help'] as const;
export type MenuHomeItem = (typeof MENU_HOME_ITEMS)[number];

/** The model step's detection (12/10 第 9 點): main is asked again, its answer came, or the asking failed. */
export type MenuDetect = 'running' | 'done' | 'failed';

/** The menu as `window.__pixelOffice.state()` reports it. */
export interface ModelMenuDump {
  open: boolean;
  /** `home` picks what to do (12/10 第 9 點), `model` picks the controller, `conversation` (12/8) how its terminal starts. */
  step: 'home' | 'model' | 'conversation';
  /** The item under the home step's cursor; null on the other steps. */
  homeItem: MenuHomeItem | null;
  /** The model step's detection, kept through the conversation step; null on the home step. */
  detect: MenuDetect | null;
  /** The model step's cursor and row, kept through the conversation step. */
  selectedIndex: number;
  /** The model rows (`ModelSwitchRow.key`) and each one's efforts, as the user can pick them; `null` for a row with none. */
  models: { key: string; efforts: (Effort | null)[] }[];
  /** The row under the cursor, its effort now, and what Enter starts there; all null with no rows. */
  selectedModel: string | null;
  selectedEffort: Effort | null;
  selectedController: ControllerId | null;
  selectedClaude: ClaudeLaunch | null;
  /** The conversation step's row keys (`ConversationRow.key`) and the one under its cursor; empty and null elsewhere. */
  rows: string[];
  selectedRow: string | null;
  /** A switch is under way. */
  busy: boolean;
  error: string | null;
}

// ---- Resuming a conversation on a switch (12/8) ----

/**
 * How the new terminal starts the controller: `new` (agy and Codex send the hand-off prompt), `resume` one listed
 * conversation by id (Claude Code `--resume <id>`, agy `--conversation <id>`), or, for Claude Code and Codex,
 * `resume-picker` (`claude --resume`, `codex resume`: their own lists).
 */
export type SwitchLaunchChoice = { kind: 'new' } | { kind: 'resume-picker' } | { kind: 'resume'; id: string };

/**
 * Every way main starts a controller's terminal: a switch's choice, or `interactive`, the CLI alone with no hand-off
 * prompt (a room's 「＋」, 12/10 第 11 點 審查第 3 點), so nothing runs until the player types. Main only: the renderer
 * never asks for it.
 */
export type TerminalLaunch = SwitchLaunchChoice | { kind: 'interactive' };

/**
 * One conversation the second step may offer (12/8 v2), read from agy's or Claude Code's own files on this computer.
 * Only the cleaned snippet and title leave the main process; the files are never copied or kept.
 */
export interface ConversationEntry {
  /** A lowercase UUID (`isValidConversationId`). */
  id: string;
  modifiedMs: number;
  /** Probably open in another terminal right now. */
  active: boolean;
  /** The user's last message in it, cleaned for display (`conversationSnippet`). */
  snippet: string;
  /**
   * Claude Code only: its name as Claude Code shows it (the one given with `/rename`, else the one it generated),
   * cleaned like the snippet; the row shows it in place of the snippet (12/10 對話標題). Null for agy or when it has none.
   */
  title: string | null;
  /** Claude Code only: the folder it started in, where `claude --resume` must run. Null for agy or when unknown. */
  launchCwd: string | null;
}

/** One row of the menu's second step. */
export interface ConversationRow {
  /** `new`, `resume-picker` or `resume:<id>`: what `state()` reports. */
  key: string;
  choice: SwitchLaunchChoice;
  /** Plain text for display. */
  label: string;
}

/** What the main process gives the renderer for the second step, once a model is picked. */
export interface ConversationMenuData {
  controller: ControllerId;
  /** The row to start on is the first. */
  rows: ConversationRow[];
  /** A short note when the conversations could not be read; null otherwise. */
  warning: string | null;
}

// ---- AI 找我 (M3) ----

/** 1: walks over, toast, sound and log. 2: walks over and log only. */
export type FindMeTier = 1 | 2;

/** `quota_reset` and `workflow_expired` (M8) come from the workflow board's service, not from an event. */
export const FIND_ME_REASONS = ['waiting_user', 'opus_stop', 'opus_exhausted', 'delegate_done', 'subagent_done', 'notify', 'quota_reset', 'workflow_expired'] as const;
export type FindMeReason = (typeof FIND_ME_REASONS)[number];

/** One time a creature comes to find the player, as the state machine raises it. Plain data, no command, no cwd. */
export interface FindMeCall {
  /** Decided by the event that raised it, so a notifier can drop a repeat. */
  id: string;
  /** ISO 8601, the event's own time. */
  ts: string;
  model: ModelId;
  /** What the creature that walks over looks like: its name in the toast and the log. */
  look: Look;
  /** The creature that walks over. */
  instanceId: string;
  tier: FindMeTier;
  reason: FindMeReason;
  /**
   * The name of the room it was raised in as its tab shows it, whose creature walks over (12/10 第 11 點); null:
   * whichever room is current, as for the calls no project owns (the workflow board's, a room with no project).
   */
  project: string | null;
  /** Plain text. */
  summary: string;
}

/** One `find-me.jsonl` line. Parse it with `parseFindMeLine`. */
export type FindMeEntry = { v: 1 } & FindMeCall;

/**
 * A call as the office hands it on (12/10 第 11 點): `room` is the id of the room it was raised in, for as long as the
 * office runs, so the renderer never matches rooms by name; null: whichever room is current (the workflow board's).
 * The log keeps no room id: the next run numbers its rooms anew.
 */
export type RoomCall = FindMeCall & { room: number | null };

/** What `office:find-me` pushes: the logged entry, its room, and whether it was toast-worthy (Tier 1, isolated mode or not). */
export type FindMeEvent = FindMeEntry & { room: number | null; toast: boolean };

/** Which sound played for the last Tier 1 call: built-in default, or the user's custom file. */
export type SoundSource = 'default' | 'custom';
export type CustomSoundMime = 'audio/wav' | 'audio/mpeg' | 'audio/ogg';

/** Custom sound bytes sent from main to the renderer: bytes and MIME only, never a path. */
export interface CustomSoundData {
  bytes: Uint8Array;
  mime: CustomSoundMime;
}

/** Where a creature is in a visit to the player. */
export const VISIT_STATES = ['seated', 'going', 'talking', 'returning', 'queued'] as const;
export type VisitState = (typeof VISIT_STATES)[number];

// ---- File cabinet (M3) ----

/** The window's tabs. Main lists the first three; the last, the manual (12/9 第 5 點), is fixed text the renderer carries. */
export const CABINET_TABS = ['claude_md', 'skills', 'plugins', 'manual'] as const;
export type CabinetTab = (typeof CABINET_TABS)[number];

/** What the cabinet lists. A plugin skill carries no path and can never be opened: only its name and description leave main. */
export type CabinetItem =
  | { id: string; tab: 'claude_md' | 'skills'; scope: 'global' | 'project'; name: string; description: string | null; displayPath: string }
  | { id: string; tab: 'plugins'; plugin: string; name: string; description: string | null };

export interface CabinetListData {
  items: CabinetItem[];
  /** The bound folder's name only; null when no project is bound. */
  projectName: string | null;
  warnings: string[];
}

export type CabinetReadResult = { ok: true; id: string; title: string; content: string; truncated: boolean } | { ok: false; error: string };

// ---- Office snapshot: main process -> renderer ----

export interface TaskHistoryEntry {
  /** ISO 8601. */
  ts: string;
  /** Redacted short summary. */
  summary: string;
  outcome: TaskOutcome;
}

/** How a task ended. `interrupted`: agy reported the run canceled or failed (USER_CANCELED, ERROR). */
export const TASK_OUTCOMES = ['done', 'timed_out', 'rate_limited', 'interrupted'] as const;
export type TaskOutcome = (typeof TASK_OUTCOMES)[number];

export interface SubagentInfo {
  agentId: string;
  agentType: string | null;
  /** From `PostToolUse(Agent).tool_response.resolvedModel`; null until it arrives. */
  actualModel: string | null;
}

/** One creature instance as the state machine sees it. No tiles: placement belongs to the renderer. */
export interface CreatureSnapshot {
  /** `model:<id>` for the five fixed creatures, `subagent:<agent_id>` for each live subagent (correction 10). */
  instanceId: string;
  /** The seat, and the quota it shows. Every Claude subagent counts as `sonnet` (correction 6). */
  id: ModelId;
  /** What it looks like, apart from its seat: the model it runs now (12/9 第 3 點). */
  look: Look;
  state: AgentState;
  activityState: ActivityState;
  quota: NormalizedQuota;
  /** Whole seconds until an exhausted quota resets; null otherwise. */
  countdownSec: number | null;
  bubble: '!' | null;
  project: string | null;
  /** What the creature is doing, in plain text (null when idle). Never a command or tool input. */
  task: string | null;
  /** The tool it called last in its current work, for its desk monitor; null when idle or before its first tool. */
  toolName: string | null;
  startedAtEpochMs: number | null;
  /** Oldest first, at most 5. */
  history: TaskHistoryEntry[];
  subagent: SubagentInfo | null;
}

/**
 * One room of the office (12/10 第 11 點): a project, with its own creatures and desks. A folder name only, never a
 * path, a cwd or anything its STATE.md says.
 */
export interface RoomSnapshot {
  /** Stable while the office runs: the renderer asks main to switch or unpin by it. */
  id: number;
  /**
   * The folder's name, and while another room's folder has that name too, the folder it is in (優化第 4 點); null for
   * the room of an office opened with no project, until a project's work shows up.
   */
  name: string | null;
  /**
   * Its tab's colour, `#rrggbb` from the room palette, which the terminals the office opens for it share (12/10 分頁顏色):
   * no two rooms have one while the palette lasts. Null with `name`.
   */
  color: string | null;
  current: boolean;
  /** Kept as a tab while idle: the project the office opened for, and those added with 「＋」 (`launcher.json`). */
  pinned: boolean;
  /** Active sessions working in it. */
  sessions: number;
  /** Creatures at work in it: anything but idle. */
  busy: number;
  /** 「AI 找我」 calls raised while it was not the current room, still waiting for the player to come. */
  findMe: number;
  /**
   * Its tab shows 「!」: it is not the current room, and a call waits there, or someone in it waits on the player (a
   * permission, a finished turn) and was not yet waiting when the player last left it. Going there clears it.
   */
  attention: boolean;
}

export interface OfficeSnapshot {
  /** Grows with every change in any room. */
  seq: number;
  generatedAtMs: number;
  /** The current room's controller. While agy is it, Opus's quota comes from the agy group its model runs on: Claude, or Gemini for Neon and Carbon. */
  controller: ControllerId;
  /** The current room has had an event from Codex's own hook (12/10 第 6 點), so Codex's card shows its work. */
  codexHooked: boolean;
  /** The current room's: the five fixed creatures first, then one per live subagent. */
  creatures: CreatureSnapshot[];
  /** Every room, in tab order; exactly one is current. */
  rooms: RoomSnapshot[];
}

/** What a room switch hands the renderer: the new room's snapshot, and the calls that waited for the player there. */
export interface RoomSwitch {
  snapshot: OfficeSnapshot;
  calls: RoomCall[];
}

// ---- `window.__pixelOffice.state()` and `--dump-state` ----

/** The inspect popup the player opens by standing next to a busy creature: exactly what the card shows. */
export interface PopupDump {
  instanceId: string;
  id: ModelId;
  /** Names the creature on the card. */
  look: Look;
  state: AgentState;
  task: string | null;
  elapsedSec: number | null;
  remainingPct: number | null;
  subagent: SubagentInfo | null;
  /** The folder's name only; null when the creature has no project. */
  project: string | null;
  /** Newest first, at most 5: the newest is the card's 「上次」 line, the rest its 「更早」 rows. */
  history: TaskHistoryEntry[];
}

export interface CreatureDump {
  instanceId: string;
  id: ModelId;
  look: Look;
  tile: Tile;
  /**
   * Where it sits: a fixed creature's own seat; a subagent's guest seat or waiting tile (M4 D6), null once it got up to
   * leave by a door.
   */
  seat: Tile | null;
  facing: Facing;
  state: AgentState;
  quotaColor: QuotaColor;
  remainingPct: number | null;
  countdownSec: number | null;
  /** The 「!」 drawn over its head: null once the player has seen this wait (12/10 第 3 點). */
  bubble: '!' | null;
  task: string | null;
  project: string | null;
  subagent: SubagentInfo | null;
  visit: VisitState;
  /** The speech bubble while it talks to the player. */
  speech: string | null;
  /**
   * The monitor on its desk, which stays there while the creature visits the player. Null: no monitor (a subagent on a
   * waiting tile, or one leaving).
   */
  monitorColor: MonitorColor | null;
  /** What it does while idle (M4 D5); `none` while it works or visits the player. */
  idle: IdleMode;
}

/** How many calls reached the player this run, and how many made a toast or a sound. */
export interface NotifyCounters {
  tier1: number;
  tier2: number;
  toast: number;
  sound: number;
  /** Which sound played last (`default` or `custom`), or null before any sound has played. */
  lastSound: SoundSource | null;
}

/** The in-window fallback for a Tier 1 toast, while it shows. */
export interface BannerDump {
  model: ModelId;
  summary: string;
  /** Opus ran out: the banner takes a click, which opens the model switch menu (M5). */
  offersSwitch: boolean;
  /** A temporary workflow ran out: the banner takes a click, which opens the workflow board (M8 D6). */
  offersWorkflow: boolean;
  /** A call from another room: the banner takes a click, which switches to that room, by its id (12/10 第 11 點); null otherwise. */
  offersRoom: number | null;
}

export interface LogViewDump {
  count: number;
  selectedIndex: number;
  error: string | null;
}

/** The subagent list (12/9 第 3 點) while it shows: how many live subagents it lists, and the selected row. */
export interface SubagentListDump {
  count: number;
  selectedIndex: number;
}

export interface CabinetViewDump {
  tab: CabinetTab;
  selectedIndex: number;
  selectedId: string | null;
  /** The item open for reading; null on the list. */
  viewingId: string | null;
  itemCount: number;
  error: string | null;
  /** The first line of the open file in view; 0 on the list. */
  scrollTop: number;
}

/** A new version of the app (auto-update): main owns it, the renderer only shows it. */
export type UpdateState =
  | { phase: 'none' }
  | { phase: 'available'; version: string }
  | { phase: 'downloading'; version: string; percent: number }
  | { phase: 'installing'; version: string }
  | { phase: 'failed'; version: string; message: string };

/** The update as the office shows it: the box stands while there is one, the banner until the player closes it. */
export type UpdateDump = UpdateState & { bannerShown: boolean };

/**
 * A thing on the map the player can use by standing next to it. `door`: the doors while 「+N」 shows over them, which
 * open the subagent list (12/9 第 3 點). `console`: the control panel that opens the accounts window (第 4 點).
 */
export type ObjectKind = 'terminal' | 'file' | 'cabinet' | 'board' | 'update_box' | 'door' | 'console';

/** What a left click on the office picked: the player walks there, then uses it (an object) or faces it (a creature). */
export type ClickTarget = { kind: ObjectKind } | { kind: 'creature'; key: CreatureKey } | { kind: 'floor'; tile: Tile };

/** A click walk under way: what it is for, and the tile the current path ends on. */
export interface RouteDump {
  kind: ClickTarget['kind'];
  to: Tile;
}

export interface OfficeStateDump {
  /** `route` is the click walk under way, null with none. */
  player: { tile: Tile; facing: Facing; moving: boolean; frame: number; route: RouteDump | null };
  /** The five fixed creatures, then the subagents drawn, in arrival order. */
  creatures: CreatureDump[];
  /** Live subagents not drawn: every guest seat and waiting tile is taken (M4 D6). 「+N」 shows it at the doors. */
  offstageSubagents: number;
  /** The subagent list 「+N」 opens (12/9 第 3 點); null while closed. */
  subagentList: SubagentListDump | null;
  /** The line under each fixed desk: the workflow roles it covers (12/9 第 3 點); empty for none. */
  deskLabels: Readonly<Record<ModelId, string>>;
  /** The tabs at the top (12/10 第 11 點), in their order; every other field is the current room's. */
  rooms: RoomSnapshot[];
  /** The current room's name as its tab shows it; null for the room of an office opened with no project. */
  currentRoom: string | null;
  /** How long a creature has nothing to do before it dozes or heads for the pantry; null: never (isolated by default). */
  idleThresholdMs: number | null;
  popup: PopupDump | null;
  /** The `seq` of the last snapshot applied; 0 before the first. */
  snapshotSeq: number;
  controller: ControllerId;
  /** Null when there is no menu to report. */
  modelMenu: ModelMenuDump | null;
  notifications: NotifyCounters;
  /** Null while hidden. */
  banner: BannerDump | null;
  /** Null while closed. */
  logView: LogViewDump | null;
  /** Null while closed. */
  cabinet: CabinetViewDump | null;
  update: UpdateDump;
  /** The workflow board (M8 D11); null while closed. */
  workflowBoard: WorkflowBoardDump | null;
  /** The workflow last written; null until main first answers. */
  workflow: WorkflowStatus | null;
  /** The one-click setup window (12/9 第 1 點); null while closed. */
  setup: SetupWindowDump | null;
  /** The accounts window (12/9 第 4 點); null while closed. */
  accounts: AccountsWindowDump | null;
  /** The tutorial (12/10 第 7 點); null while closed. */
  tutorial: TutorialDump | null;
}

/** The tutorial as a test sees it: the page shown, counted from 1 as on screen, of how many, and its picture. */
export interface TutorialDump {
  page: number;
  pages: number;
  id: TutorialPageId;
  image: string;
}

/** The setup window as a test sees it: the step, each item, the cursor, and what the last write did. */
export interface SetupWindowDump {
  /** `items` lists them; `confirm` shows the files a write would change; `busy` waits for the write. */
  step: 'loading' | 'failed' | 'items' | 'confirm' | 'busy';
  /** False in a source checkout run in default mode, which offers no setup. */
  available: boolean;
  /** The row under the cursor: an item id, `install`, `remove` or `later`; null with none. */
  row: string | null;
  items: { id: SetupItemId; status: SetupStatus; checked: boolean; installable: boolean; removable: boolean }[];
  /** The write the confirm or busy step is for. */
  op: 'install' | 'remove' | null;
  /** The confirm step's files, as shown. */
  files: string[];
  /** The last write: the items it changed, the backups it made, what failed. */
  changed: SetupItemId[];
  backups: string[];
  errors: string[];
  error: string | null;
}

/** The accounts window as a test sees it (12/9 第 4 點): the step, each account, the cursor, and what it says. */
export interface AccountsWindowDump {
  /** `list` shows the accounts; `confirm` asks before a terminal opens; `busy` waits for it to open. */
  step: 'loading' | 'failed' | 'list' | 'confirm' | 'busy';
  /** The account under the cursor; null while loading or failed. */
  row: AccountId | null;
  accounts: { id: AccountId; installed: boolean; login: LoginState }[];
  /** The action the confirm or busy step is for. */
  action: AccountAction | null;
  /** How many status checks have answered since the window opened. */
  checks: number;
  notice: string | null;
  error: string | null;
}
