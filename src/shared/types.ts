export const MODEL_IDS = ['opus', 'neon', 'hydrogen', 'grok', 'sonnet'] as const;
export type ModelId = (typeof MODEL_IDS)[number];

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

export interface Tile {
  x: number;
  y: number;
}

// ---- Quota (plan 4.5) ----

/** `unmeasured`: a source with no percentage (Grok) that is not at its limit. `unknown`: missing or stale data. */
export type QuotaStatus = 'ok' | 'low' | 'exhausted' | 'unmeasured' | 'unknown';
export type QuotaWindow = '5h' | '7d' | 'weekly' | 'state_md';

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

/** Who takes over the work: Claude Code, or agy running one of its `claude-*` models. Parse with `parseControllerId`. */
export type ControllerId = 'claude' | `agy:${string}`;

/** One `claude-*` line of `agy models`, its id already through the whitelist. */
export interface AgyModelEntry {
  id: string;
  /** Plain text for display. */
  name: string;
}

/** One menu row. The CLI and the agy model follow from `controller` (`agyModelOf`). */
export interface ModelSwitchOption {
  controller: ControllerId;
  /** Plain text for display. */
  label: string;
}

export type AgyModelsSource = 'live' | 'cache' | 'fixture' | 'unavailable';

/** What the main process gives the renderer to draw the menu. */
export interface ModelSwitchMenuData {
  controller: ControllerId;
  /** Claude Code first, then agy's models in agy's order. */
  options: ModelSwitchOption[];
  /** The bound folder's name only, never its full path; null when no project is bound. */
  projectName: string | null;
  modelsSource: AgyModelsSource;
  /** A short note when agy's list could not be read; null otherwise. */
  warning: string | null;
}

export type ModelSwitchResult = { ok: true; controller: ControllerId } | { ok: false; error: string };

/** The menu as `window.__pixelOffice.state()` reports it. */
export interface ModelMenuDump {
  open: boolean;
  selectedIndex: number;
  selectedController: ControllerId | null;
  options: ControllerId[];
  /** A switch is under way. */
  busy: boolean;
  error: string | null;
}

// ---- Office snapshot: main process -> renderer ----

export interface TaskHistoryEntry {
  /** ISO 8601. */
  ts: string;
  /** Redacted short summary. */
  summary: string;
  outcome: 'done' | 'timed_out' | 'rate_limited';
}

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
  /** The sprite and seat. Every Claude subagent is drawn as `sonnet` (correction 6). */
  id: ModelId;
  state: AgentState;
  activityState: ActivityState;
  quota: NormalizedQuota;
  /** Whole seconds until an exhausted quota resets; null otherwise. */
  countdownSec: number | null;
  bubble: '!' | null;
  project: string | null;
  task: string | null;
  /** Redacted, at most 120 characters. */
  commandPreview: string | null;
  toolName: string | null;
  startedAtEpochMs: number | null;
  /** Oldest first, at most 5. */
  history: TaskHistoryEntry[];
  subagent: SubagentInfo | null;
}

export interface OfficeSnapshot {
  /** Grows with every change. */
  seq: number;
  generatedAtMs: number;
  /** While agy is the controller, Opus's quota comes from agy's Claude group. */
  controller: ControllerId;
  /** The five fixed creatures first, then one per live subagent. */
  creatures: CreatureSnapshot[];
}

// ---- `window.__pixelOffice.state()` and `--dump-state` ----

/** The inspect popup the player opens by standing next to a busy creature: exactly what the card shows. */
export interface PopupDump {
  instanceId: string;
  id: ModelId;
  state: AgentState;
  commandPreview: string | null;
  /** The tool the preview came from: only a shell command reads as `$ command`. */
  toolName: string | null;
  task: string | null;
  elapsedSec: number | null;
  remainingPct: number | null;
  subagent: SubagentInfo | null;
  /** The newest history entry. */
  lastResult: TaskHistoryEntry | null;
}

export interface CreatureDump {
  instanceId: string;
  id: ModelId;
  tile: Tile;
  facing: Facing;
  state: AgentState;
  quotaColor: QuotaColor;
  remainingPct: number | null;
  countdownSec: number | null;
  bubble: '!' | null;
  commandPreview: string | null;
  task: string | null;
  project: string | null;
  subagent: SubagentInfo | null;
}

export interface OfficeStateDump {
  player: { tile: Tile; facing: Facing; moving: boolean; frame: number };
  creatures: CreatureDump[];
  popup: PopupDump | null;
  /** The `seq` of the last snapshot applied; 0 before the first. */
  snapshotSeq: number;
  controller: ControllerId;
  /** Null when there is no menu to report. */
  modelMenu: ModelMenuDump | null;
}
