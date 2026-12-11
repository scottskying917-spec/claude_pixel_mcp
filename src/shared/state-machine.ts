/**
 * The office's six states (plan 4.4, corrections C2 and 14), driven by `events.jsonl` lines.
 *
 * Every deadline counts from the event's own `ts`, never from the clock at apply time. Replaying an old
 * `events.jsonl` and then calling `tickTimeouts(now)` therefore ends everything that would have timed out
 * meanwhile: opening the window never shows a zombie.
 */
import type { PixelAgy, PixelEvent, PixelSubagent } from './formats.ts';
import { controllerLook, lookOfModel } from './looks.ts';
import { AGENT_TOOLS, BASH_TOOLS } from './model-detector.ts';
import { agyModelOf } from './model-switch.ts';
import { QUOTA_OUT, QUOTA_OUT_SWITCH, REPLY, SUBAGENT_FINISHED, SUBAGENT_STARTED, TURN_DONE, plainPhrase } from './plain-text.ts';
import { UNKNOWN_QUOTA, countdownSec, normalizeAllQuotas, type QuotaInputs } from './quota-normalizer.ts';
import {
  DELEGATE_MODELS,
  MODEL_IDS,
  type ActivityState,
  type ClaudeLaunch,
  type ControllerId,
  type CreatureKey,
  type CreatureSnapshot,
  type DelegateModel,
  type FindMeCall,
  type FindMeReason,
  type FindMeTier,
  type Look,
  type ModelId,
  type NormalizedQuota,
  type OfficeSnapshot,
  type SubagentInfo,
  type TaskHistoryEntry,
} from './types.ts';

/** Anti-zombie limits: a busy state with no newer event ends after these (plan 4.4). */
export const TIMEOUT_MS = {
  /** Work by each creature. Opus's value covers its non-Bash tools. */
  work: { opus: 120_000, neon: 600_000, hydrogen: 600_000, grok: 300_000, sonnet: 600_000 } satisfies Record<ModelId, number>,
  /** Opus running a foreground Bash command. */
  opusBash: 300_000,
  /** Opus after starting a background `agy -p` or `grok -p`. */
  backgroundDelegating: 30_000,
  waitingUser: 30 * 60_000,
  /** Anti-zombie limit for a post-Stop wait: stays until the reply, or 12 hours if Claude Code closed without SessionEnd. */
  awaitingReply: 12 * 60 * 60_000,
} as const;

/** A session with no event for this long has ended (M4 D7), whether or not its SessionEnd arrived. */
export const SESSION_TIMEOUT_MS = 30 * 60_000;

export const HISTORY_LENGTH = 5;
/** Notifications that mean Claude is waiting on the user. */
const WAITING_NOTIFICATIONS: ReadonlySet<string | null> = new Set(['permission_prompt', 'idle_prompt']);

type BusyState = Exclude<ActivityState, 'idle'>;

export interface Activity {
  state: BusyState;
  startedAtMs: number;
  deadlineMs: number;
  sessionId: string | null;
  /** Plain text for the card, and what the history and a find-me call keep. */
  task: string;
  /**
   * The step agy itself reports while Claude's `agy -p` runs (plan G3): the card shows it instead of the task, which the
   * history keeps. Null when no finer step is known.
   */
  step: string | null;
  /** The tool this creature called last in this activity, for its desk monitor (M4 D2); null before its first. */
  toolName: string | null;
  /** Raised by an agy hook event rather than a Claude Code one: a wait holds only against the same tool. */
  fromAgy: boolean;
  /** The model the work runs on, when an event names it (agy's model, an `agy -p --model`): a delegate's look. */
  model: string | null;
}

export interface CreatureRuntime {
  instanceId: string;
  id: ModelId;
  /** Null means idle. */
  activity: Activity | null;
  project: string | null;
  history: TaskHistoryEntry[];
  subagent: SubagentInfo | null;
  /** A subagent's own task: the description of the Agent call that launched it, once known. */
  description: string | null;
}

/** A background `agy -p`/`grok -p`. Done when its id leaves its caller's `background_tasks`, when U2 sees its output finish, or at its deadline. */
export interface BackgroundJob {
  taskId: string;
  model: DelegateModel;
  /** The instance that started it: only that caller's Stop/SubagentStop lists it. */
  ownerId: string;
  sessionId: string | null;
  deadlineMs: number;
  /** `~`-folded, as in events.jsonl. */
  outputPath: string | null;
}

/** How many stopped subagents the office remembers, to ignore their late events. */
export const STOPPED_SUBAGENTS_REMEMBERED = 64;
/** How many sessions the office remembers as just stopped, to know their late idle_prompt. */
export const STOPPED_SESSIONS_REMEMBERED = 64;
/**
 * How long a session's Stop waits before it brings anyone over (12/11): one still open by then waits on the player.
 * A one-shot run (`claude -p`, which a controller's script may start in the project) ends its session within a few
 * tenths of a second of its Stop, and nobody can reply to it.
 */
export const STOP_GRACE_MS = 3000;
/** How many ended sessions the office remembers, to know a one-shot run's late Stop after its SessionEnd. */
export const ENDED_SESSIONS_REMEMBERED = 64;
/**
 * A controller-marked agy conversation that starts while the controller seat works for another one within this long is
 * an `agy -p` the controller itself runs (the marker is inherited by everything it starts), not a new controller turn.
 */
export const NESTED_AGY_WINDOW_MS = 60_000;

export interface OfficeMachine {
  /** Keyed by instance id; the five fixed creatures come first. */
  creatures: Map<string, CreatureRuntime>;
  /** Keyed by background task id. */
  backgroundJobs: Map<string, BackgroundJob>;
  /**
   * Keyed by agent id, oldest first, each with the Sonnet seat's history entry for it. Async hooks can append a
   * subagent's last tool call, or the PostToolUse(Agent) that launched it, after its SubagentStop; those must not
   * bring it back.
   */
  stoppedSubagents: Map<string, TaskHistoryEntry>;
  quotas: Readonly<Record<ModelId, NormalizedQuota>>;
  /** Decides where Opus's quota comes from; change it only through `setController`. */
  controller: ControllerId;
  /** How Claude Code last started from the menu: the controller's look while it is in control. Null: none chosen. */
  claude: ClaudeLaunch | null;
  /** Grows with every change, so a listener can skip a snapshot it already has. */
  seq: number;
  /** Calls raised and not yet drained (M3 D2). Pure data: the caller decides what reaches the player. */
  calls: FindMeCall[];
  /**
   * Sessions whose main agent stopped and has done nothing since, oldest first. Claude Code sends idle_prompt about
   * a minute after a Stop; in such a session it is the same stop, so nobody comes twice.
   */
  stoppedSessions: Set<string>;
  /** Stop calls waiting out `STOP_GRACE_MS`, by session: its SessionEnd or its next work drops one. */
  heldStops: Map<string, HeldStop>;
  /**
   * Sessions ended and silent since, oldest first, with their end's time: a one-shot run may send one more Stop after
   * its SessionEnd.
   */
  endedSessions: Map<string, number>;
  /** Controller-marked agy conversations taken as the controller's own `agy -p` runs, oldest first (NESTED_AGY_WINDOW_MS). */
  nestedAgy: Set<string>;
  /** Active sessions by id, first seen first: what the room's tab counts (M4 D7). */
  sessions: Map<string, SessionRuntime>;
  /** An event from Codex's own hook has reached this room (12/10 第 6 點): its card no longer asks for the hook. */
  codexHooked: boolean;
}

export interface SessionRuntime {
  /** The newest event's own time. */
  lastEventMs: number;
}

export const fixedInstanceId = (id: ModelId): CreatureKey => `model:${id}`;
export const subagentInstanceId = (agentId: string): CreatureKey => `subagent:${agentId}`;

const newCreature = (instanceId: string, id: ModelId, subagent: SubagentInfo | null): CreatureRuntime => ({
  instanceId,
  id,
  activity: null,
  project: null,
  history: [],
  subagent,
  description: null,
});

export function createOfficeMachine(): OfficeMachine {
  return {
    creatures: new Map(MODEL_IDS.map((id) => [fixedInstanceId(id), newCreature(fixedInstanceId(id), id, null)])),
    backgroundJobs: new Map(),
    stoppedSubagents: new Map(),
    quotas: Object.fromEntries(MODEL_IDS.map((id) => [id, UNKNOWN_QUOTA])) as Record<ModelId, NormalizedQuota>,
    controller: 'claude',
    claude: null,
    seq: 0,
    calls: [],
    stoppedSessions: new Set(),
    heldStops: new Map(),
    endedSessions: new Map(),
    nestedAgy: new Set(),
    sessions: new Map(),
    codexHooked: false,
  };
}

// ---- Creatures ----

const fixed = (m: OfficeMachine, id: ModelId) => m.creatures.get(fixedInstanceId(id))!;

/** The subagent's own creature, created on first sight: SubagentStart may predate the window, or come after its tools. */
function subagentCreature(m: OfficeMachine, sub: PixelSubagent): CreatureRuntime {
  const instanceId = subagentInstanceId(sub.agent_id);
  let creature = m.creatures.get(instanceId);
  if (!creature) {
    creature = newCreature(instanceId, 'sonnet', { agentId: sub.agent_id, agentType: sub.agent_type, actualModel: sub.model });
    m.creatures.set(instanceId, creature);
  }
  creature.subagent!.agentType ??= sub.agent_type;
  return creature;
}

/** Who made the event: the subagent it names, or Opus. */
const callerOf = (m: OfficeMachine, e: PixelEvent) => (e.subagent ? subagentCreature(m, e.subagent) : fixed(m, 'opus'));

/** A reviewer or verifier subagent verifies for its whole life; every other caller works between tools. */
const restingState = (c: CreatureRuntime): BusyState => (/review|verif/i.test(c.subagent?.agentType ?? '') ? 'verifying' : 'working');

const toolTimeout = (c: CreatureRuntime, isBash: boolean) => (c.id === 'opus' && isBash ? TIMEOUT_MS.opusBash : TIMEOUT_MS.work[c.id]);

/** The creature is busy for a session other than the event's. */
const busyInOtherSession = (c: CreatureRuntime, e: PixelEvent) =>
  c.activity !== null && c.activity.sessionId !== null && e.session_id !== null && c.activity.sessionId !== e.session_id;

/** Whether `e` comes from the tool (agy or Claude Code) that raised `a`. */
const sameTool = (a: Activity, e: PixelEvent) => a.fromAgy === (e.antigravity !== null);

/**
 * A Claude session's wait on the user ends only with that session's next event (plan 4.4); other Claude sessions leave
 * it be, since each one ends with its SessionEnd. agy has no SessionEnd, so its wait holds against nothing: a new agy
 * conversation or Claude's work takes the seat. Neither does Claude's wait hold against agy's work.
 */
const heldByOtherSession = (c: CreatureRuntime, e: PixelEvent) =>
  c.activity?.state === 'waiting_user' && !c.activity.fromAgy && e.antigravity === null && busyInOtherSession(c, e);

/** `c` already waits on the player for this tool: a newer wait of the same tool is the same wait. */
const waitsForSameTool = (c: CreatureRuntime, e: PixelEvent) => c.activity?.state === 'waiting_user' && sameTool(c.activity, e);

/** What the card says for an event. A v1 line's summary is raw text, so it is rebuilt from the line's fields. */
const taskOf = (e: PixelEvent): string => (e.v === 2 && e.summary) || plainPhrase(e);

/** The caller's own description (a v2 summary that says more than the fixed phrase), or null. */
function descriptionOf(e: PixelEvent): string | null {
  const task = taskOf(e);
  return task === plainPhrase(e) ? null : task;
}

/**
 * `c` is busy from `e` on. `e`'s tool is `c`'s only when `c` made the call: a delegate or a subagent that another
 * caller's event puts to work keeps its own tool. An event that names no tool keeps the last one. The work runs on
 * `model`: agy's own, unless the caller says (a delegated `agy -p --model`).
 */
function busy(
  c: CreatureRuntime,
  state: BusyState,
  e: PixelEvent,
  atMs: number,
  timeoutMs: number,
  { task = taskOf(e), calledTool = true, model = e.antigravity?.model ?? null }: { task?: string; calledTool?: boolean; model?: string | null } = {},
): void {
  const toolName = (calledTool ? e.tool_name : null) ?? c.activity?.toolName ?? null;
  c.activity = { state, startedAtMs: atMs, deadlineMs: atMs + timeoutMs, sessionId: e.session_id, task, step: null, toolName, fromAgy: e.antigravity !== null, model };
  c.project = e.project ?? c.project;
}

function record(c: CreatureRuntime, entry: TaskHistoryEntry): void {
  c.history.push(entry);
  if (c.history.length > HISTORY_LENGTH) c.history.shift();
}

const iso = (ms: number) => new Date(ms).toISOString();

/** Back to idle, with the finished task in the history. */
function finish(c: CreatureRuntime, outcome: TaskHistoryEntry['outcome'], atMs: number): void {
  if (!c.activity) return;
  record(c, { ts: iso(atMs), summary: c.activity.task, outcome });
  c.activity = null;
}

/** A subagent leaves the office; the Sonnet seat keeps its own task as the result. Returns that history entry. */
function endSubagent(m: OfficeMachine, c: CreatureRuntime, outcome: TaskHistoryEntry['outcome'], atMs: number): TaskHistoryEntry {
  const seat = fixed(m, 'sonnet');
  const entry = { ts: iso(atMs), summary: c.description ?? SUBAGENT_FINISHED, outcome };
  record(seat, entry);
  seat.project = c.project ?? seat.project;
  m.creatures.delete(c.instanceId);
  return entry;
}

function rememberStopped(m: OfficeMachine, agentId: string, entry: TaskHistoryEntry): void {
  m.stoppedSubagents.delete(agentId);
  m.stoppedSubagents.set(agentId, entry);
  if (m.stoppedSubagents.size > STOPPED_SUBAGENTS_REMEMBERED) m.stoppedSubagents.delete(m.stoppedSubagents.keys().next().value!);
}

/**
 * An Agent description that arrives after SubagentStop names that subagent's task in its history entry, once: a
 * later launch of the same agent id (a resumed agent) never renames an entry that already has its description.
 */
function nameStoppedSubagent(m: OfficeMachine, agentId: string, description: string | null): void {
  const entry = m.stoppedSubagents.get(agentId)!;
  const history = fixed(m, 'sonnet').history;
  const i = history.indexOf(entry);
  if (description === null || i < 0 || entry.summary !== SUBAGENT_FINISHED) return;
  history[i] = { ...entry, summary: description };
  m.stoppedSubagents.set(agentId, history[i]);
}

// ---- AI 找我 (M3 D2) ----

/** Tier 1 asks the player to act; Tier 2 reports finished work. `notify` (null) is Tier 1 for Opus only. */
const REASON_TIER: Readonly<Record<FindMeReason, FindMeTier | null>> = {
  waiting_user: 1,
  opus_stop: 1,
  opus_exhausted: 1,
  delegate_done: 2,
  subagent_done: 2,
  notify: null,
  // Raised by the workflow service (M8), never by the machine: listed so the table stays whole.
  quota_reset: 1,
  workflow_expired: 1,
};

/**
 * The call by which `c` comes to find the player. `key` is what the event says to make the id unique and the same on
 * every replay. `project` is the raising event's when it names one: Opus may have last worked for another session.
 */
function findMeCall(m: OfficeMachine, c: CreatureRuntime, reason: FindMeReason, key: string, atMs: number, summary: string, project = c.project): FindMeCall {
  const tier = REASON_TIER[reason] ?? (c.id === 'opus' ? 1 : 2);
  return { id: `${reason}:${c.instanceId}:${key}`, ts: iso(atMs), model: c.id, look: lookOf(m, c), instanceId: c.instanceId, tier, reason, project, summary };
}

/** `c` comes to find the player now (see findMeCall). */
function call(m: OfficeMachine, c: CreatureRuntime, reason: FindMeReason, key: string, atMs: number, summary: string, project = c.project): void {
  m.calls.push(findMeCall(m, c, reason, key, atMs, summary, project));
}

/**
 * A Stop's call waiting out `STOP_GRACE_MS` (12/11). `wait` is the Stop when its caller was busy for another session:
 * the caller waits for this one's reply only once the call comes, so a one-shot run never takes the seat from that work.
 */
interface HeldStop {
  call: FindMeCall;
  stopMs: number;
  dueMs: number;
  wait: PixelEvent | null;
}

/** Raises the held Stop calls due by `nowMs`, at their Stop's time, each caller waiting from then on. Returns whether any was raised. */
export function releaseHeldStops(m: OfficeMachine, nowMs: number): boolean {
  let raised = false;
  for (const [session, held] of m.heldStops) {
    if (held.dueMs > nowMs) continue;
    m.heldStops.delete(session);
    m.calls.push(held.call);
    if (held.wait !== null) {
      const caller = callerOf(m, held.wait);
      if (!waitsForSameTool(caller, held.wait)) waitForReply(caller, held.wait, held.stopMs);
    }
    raised = true;
  }
  return raised;
}

/** Forgets the held Stop calls: a replay's, like its other calls, never reach the player. */
export function dropHeldStops(m: OfficeMachine): void {
  m.heldStops.clear();
}

/** Takes the calls raised so far. The office store hands them on once loaded, and drops the ones a replay raised. */
export function drainCalls(m: OfficeMachine): FindMeCall[] {
  const calls = m.calls;
  m.calls = [];
  return calls;
}

/**
 * A main-agent Stop starts a session's quiet; any other main-agent event but a notification ends it, and with it the
 * Stop's held call (the turn was not the last); SessionEnd drops that call too (12/11). After SessionEnd the session
 * is ended until it does anything but stop.
 */
function trackStoppedSession(m: OfficeMachine, e: PixelEvent, atMs: number): void {
  if (e.subagent !== null || e.session_id === null) return;
  // Hooks run on their own (async), so a line may land after a later one: only what came after the Stop cancels it.
  const held = m.heldStops.get(e.session_id);
  if (held && (e.event === 'SessionEnd' || (e.event !== 'Stop' && e.event !== 'Notification' && atMs >= held.stopMs))) m.heldStops.delete(e.session_id);
  if (e.event === 'SessionEnd') {
    m.endedSessions.delete(e.session_id);
    m.endedSessions.set(e.session_id, atMs);
    if (m.endedSessions.size > ENDED_SESSIONS_REMEMBERED) m.endedSessions.delete(m.endedSessions.keys().next().value!);
  } else if (e.event !== 'Stop' && atMs >= (m.endedSessions.get(e.session_id) ?? Infinity)) m.endedSessions.delete(e.session_id);
  if (e.event === 'Stop') {
    m.stoppedSessions.delete(e.session_id);
    m.stoppedSessions.add(e.session_id);
    if (m.stoppedSessions.size > STOPPED_SESSIONS_REMEMBERED) m.stoppedSessions.delete(m.stoppedSessions.values().next().value!);
  } else if (e.event !== 'Notification') m.stoppedSessions.delete(e.session_id);
}

const repeatsStop = (m: OfficeMachine, e: PixelEvent) =>
  e.notification_type === 'idle_prompt' && e.subagent === null && e.session_id !== null && m.stoppedSessions.has(e.session_id);

// ---- Delegation ----

const delegateOf = (e: PixelEvent): DelegateModel | null =>
  e.tool_name !== null && BASH_TOOLS.has(e.tool_name) && DELEGATE_MODELS.includes(e.detected_model as DelegateModel) ? (e.detected_model as DelegateModel) : null;

/**
 * A delegated call ended; the delegate stays busy while any of its background jobs still runs. Done work brings the
 * delegate over with its task; `key` names the call (its tool use or background task).
 */
function finishDelegate(m: OfficeMachine, model: DelegateModel, outcome: TaskHistoryEntry['outcome'], atMs: number, key: string): void {
  const creature = fixed(m, model);
  if (outcome === 'done' && creature.activity) call(m, creature, 'delegate_done', key, atMs, creature.activity.task);
  if ([...m.backgroundJobs.values()].some((j) => j.model === model)) {
    if (creature.activity) record(creature, { ts: iso(atMs), summary: creature.activity.task, outcome });
    return;
  }
  finish(creature, outcome, atMs);
}

/** Ends a background job. U2 calls this when the job's output file is complete. Returns whether the job was running. */
export function completeBackgroundJob(m: OfficeMachine, taskId: string, outcome: 'done' | 'timed_out', atMs: number): boolean {
  const job = m.backgroundJobs.get(taskId);
  if (!job) return false;
  m.backgroundJobs.delete(taskId);
  finishDelegate(m, job.model, outcome, atMs, `bg:${taskId}`);
  m.seq++;
  return true;
}

/** A job no longer in its caller's `background_tasks` has finished. Null means the event had no list. */
function reconcileJobs(m: OfficeMachine, ownerId: string, e: PixelEvent, atMs: number): void {
  if (e.background_task_ids === null) return;
  const running = new Set(e.background_task_ids);
  for (const job of [...m.backgroundJobs.values()]) {
    const sameSession = job.sessionId === null || e.session_id === null || job.sessionId === e.session_id;
    if (job.ownerId === ownerId && sameSession && !running.has(job.taskId)) completeBackgroundJob(m, job.taskId, 'done', atMs);
  }
}

// ---- Events ----

function onPreToolUse(m: OfficeMachine, e: PixelEvent, atMs: number): void {
  const caller = callerOf(m, e);
  const tool = e.tool_name ?? '';
  const isBash = BASH_TOOLS.has(tool);
  const delegate = delegateOf(e);
  let state: BusyState;
  let timeoutMs: number;
  if (delegate) {
    busy(fixed(m, delegate), 'working', e, atMs, TIMEOUT_MS.work[delegate], { calledTool: false, model: e.delegate_model });
    state = 'delegating';
    timeoutMs = e.run_in_background ? TIMEOUT_MS.backgroundDelegating : TIMEOUT_MS.work[delegate];
  } else if (AGENT_TOOLS.has(tool)) {
    state = 'delegating';
    timeoutMs = TIMEOUT_MS.work.sonnet;
  } else {
    state = e.is_verify === true ? 'verifying' : restingState(caller);
    timeoutMs = toolTimeout(caller, isBash);
  }
  if (!heldByOtherSession(caller, e)) busy(caller, state, e, atMs, timeoutMs);
}

function onPostToolUse(m: OfficeMachine, e: PixelEvent, atMs: number): void {
  const caller = callerOf(m, e);
  const delegate = delegateOf(e);
  if (delegate && e.background_task_id) {
    const deadlineMs = atMs + TIMEOUT_MS.work[delegate];
    m.backgroundJobs.set(e.background_task_id, {
      taskId: e.background_task_id,
      model: delegate,
      ownerId: caller.instanceId,
      sessionId: e.session_id,
      deadlineMs,
      outputPath: e.background_output_path,
    });
    const target = fixed(m, delegate);
    if (!target.activity) busy(target, 'working', e, atMs, TIMEOUT_MS.work[delegate], { calledTool: false, model: e.delegate_model });
    target.activity!.deadlineMs = Math.max(target.activity!.deadlineMs, deadlineMs);
    return; // The caller keeps delegating until its next tool or its short timeout.
  }
  if (delegate) finishDelegate(m, delegate, e.rate_limited ? 'rate_limited' : 'done', atMs, `fg:${e.tool_use_id ?? e.ts}`);
  const launched = e.launched_agent_id;
  if (launched && m.stoppedSubagents.has(launched)) nameStoppedSubagent(m, launched, descriptionOf(e));
  else if (launched) {
    // SubagentStart came first without a model or task; resolvedModel and the description join on agentId (C2, M2.6 C6).
    const sub = subagentCreature(m, { agent_id: launched, agent_type: null, model: e.resolved_model });
    sub.subagent!.actualModel = e.resolved_model ?? sub.subagent!.actualModel;
    sub.description = descriptionOf(e) ?? sub.description;
    const task = sub.description ?? SUBAGENT_STARTED;
    if (!sub.activity) busy(sub, restingState(sub), e, atMs, TIMEOUT_MS.work.sonnet, { task, calledTool: false });
    else if (sub.activity.task === SUBAGENT_STARTED) sub.activity.task = task;
  }
  if (!heldByOtherSession(caller, e)) busy(caller, restingState(caller), e, atMs, TIMEOUT_MS.work[caller.id]);
}

/** Only starting to wait brings the caller over: a permission_prompt after its PermissionRequest is the same wait. */
function waitForUser(m: OfficeMachine, e: PixelEvent, atMs: number): void {
  const caller = callerOf(m, e);
  if (waitsForSameTool(caller, e)) return;
  busy(caller, 'waiting_user', e, atMs, TIMEOUT_MS.waitingUser);
  if (!repeatsStop(m, e)) call(m, caller, 'waiting_user', `${e.session_id}:${e.ts}`, atMs, caller.activity!.task);
}

/** A session's turn or session ended: its caller goes idle, unless the caller is busy for another session. */
function finishOwnWork(m: OfficeMachine, e: PixelEvent, atMs: number, outcome: TaskHistoryEntry['outcome'] = 'done'): void {
  const caller = callerOf(m, e);
  if (!busyInOtherSession(caller, e)) finish(caller, outcome, atMs);
}

/**
 * Main-agent turn end. An async subagent may still run (Stop can precede SubagentStop), so subagents are left alone.
 * agy's Stop says how its run ended; only a finished one brings the controller over.
 */
function onStop(m: OfficeMachine, e: PixelEvent, atMs: number): void {
  // A one-shot run's last word after its own SessionEnd: the session is over, nobody waits on it.
  if (endedSilently(m, e)) return;
  const caller = callerOf(m, e);
  const outcome = e.antigravity?.outcome ?? 'done';
  const elsewhere = busyInOtherSession(caller, e);
  reconcileJobs(m, caller.instanceId, e, atMs);
  finishOwnWork(m, e, atMs, outcome);
  // A Stop that lists background work still running only pauses the task until that work reports back, so it brings
  // nobody over, and an earlier Stop of the session still held does not either.
  const wholeTaskDone = !e.background_task_ids?.length;
  if (e.subagent !== null || !wholeTaskDone) {
    if (e.session_id !== null) m.heldStops.delete(e.session_id);
    return;
  }
  const waits = !waitsForSameTool(caller, e);
  if (outcome === 'done') {
    const raised = findMeCall(m, caller, 'opus_stop', `${e.session_id}:${e.ts}`, atMs, TURN_DONE, e.project ?? caller.project);
    if (e.session_id === null) m.calls.push(raised);
    else {
      // Every session still open STOP_GRACE_MS after its Stop waits on the player, busy elsewhere or not (12/11). One
      // busy for another session waits from then on, so a one-shot run that ends first leaves that work alone.
      m.heldStops.set(e.session_id, { call: raised, stopMs: atMs, dueMs: atMs + STOP_GRACE_MS, wait: waits && elsewhere ? e : null });
      if (elsewhere) return;
    }
  }
  if (waits) waitForReply(caller, e, atMs);
}

/** `c` waits for the player's reply to the turn `e` ended. */
function waitForReply(c: CreatureRuntime, e: PixelEvent, atMs: number): void {
  busy(c, 'waiting_user', e, atMs, TIMEOUT_MS.awaitingReply, { task: REPLY, calledTool: false });
  c.activity!.toolName = null;
}

/** A prompt starts the caller's turn (Codex sends it; the office never asks Claude Code for it): it works from here. */
function onPrompt(m: OfficeMachine, e: PixelEvent, atMs: number): void {
  const caller = callerOf(m, e);
  if (!heldByOtherSession(caller, e)) busy(caller, restingState(caller), e, atMs, TIMEOUT_MS.work[caller.id]);
}

/** A continued subagent starts again under the same agent id, so it is no longer stopped. */
function onSubagentStart(m: OfficeMachine, e: PixelEvent, atMs: number): void {
  if (!e.subagent) return;
  m.stoppedSubagents.delete(e.subagent.agent_id);
  const sub = subagentCreature(m, e.subagent);
  busy(sub, restingState(sub), e, atMs, TIMEOUT_MS.work.sonnet, { task: sub.description ?? SUBAGENT_STARTED });
}

function onSubagentStop(m: OfficeMachine, e: PixelEvent, atMs: number): void {
  if (!e.subagent) return;
  const sub = subagentCreature(m, e.subagent);
  reconcileJobs(m, sub.instanceId, e, atMs);
  const entry = endSubagent(m, sub, 'done', atMs);
  rememberStopped(m, e.subagent.agent_id, entry);
  call(m, sub, 'subagent_done', e.ts, atMs, entry.summary, e.project ?? sub.project);
}

/** A late event from a subagent that already sent SubagentStop; only a new SubagentStart brings it back. */
const isLateForStoppedSubagent = (m: OfficeMachine, e: PixelEvent) =>
  e.subagent !== null && e.event !== 'SubagentStart' && m.stoppedSubagents.has(e.subagent.agent_id);

/** `emit activity`: a state set by hand, with the creature's own work timeout. Quota alone decides `exhausted`. */
function onActivity(m: OfficeMachine, e: PixelEvent, atMs: number): void {
  if (!e.detected_model || !e.state || e.state === 'exhausted') return;
  const c = fixed(m, e.detected_model);
  const startsWaiting = e.state === 'waiting_user' && c.activity?.state !== 'waiting_user';
  if (e.state === 'idle') finish(c, 'done', atMs);
  else busy(c, e.state, e, atMs, e.state === 'waiting_user' ? TIMEOUT_MS.waitingUser : TIMEOUT_MS.work[c.id]);
  if (startsWaiting) call(m, c, 'waiting_user', `${e.session_id}:${e.ts}`, atMs, c.activity!.task);
}

/** `emit notify`: the creature comes over with the given words and changes nothing else. */
function onNotify(m: OfficeMachine, e: PixelEvent, atMs: number): void {
  if (!e.detected_model) return;
  const c = fixed(m, e.detected_model);
  call(m, c, 'notify', e.ts, atMs, taskOf(e), e.project ?? c.project);
}

const HANDLERS: Readonly<Record<string, (m: OfficeMachine, e: PixelEvent, atMs: number) => void>> = {
  UserPromptSubmit: onPrompt,
  PreToolUse: onPreToolUse,
  PostToolUse: onPostToolUse,
  PermissionRequest: waitForUser,
  Notification: (m, e, atMs) => {
    if (WAITING_NOTIFICATIONS.has(e.notification_type)) waitForUser(m, e, atMs);
    else if (e.notification_type === 'ai_calls_you') onNotify(m, e, atMs);
  },
  Stop: onStop,
  SubagentStart: onSubagentStart,
  SubagentStop: onSubagentStop,
  SessionEnd: finishOwnWork,
  Activity: onActivity,
};

// ---- agy's own hook (plan G3) ----

/**
 * agy started by Claude's `agy -p`: Claude's Bash events start and finish the Gemini creature's work, so agy's events
 * only show the step it is on, on the card and the desk monitor, while that work runs.
 */
function showAgyStep(m: OfficeMachine, e: PixelEvent): void {
  if (e.detected_model !== 'neon' && e.detected_model !== 'hydrogen') return;
  const activity = fixed(m, e.detected_model).activity;
  if (activity === null || e.event === 'Stop') return;
  activity.step = taskOf(e);
  activity.toolName = e.tool_name ?? activity.toolName;
  activity.model = e.antigravity?.model ?? activity.model;
}

/** agy working on its own: its first model call of a turn and each tool call keep `c` busy on that step. */
function agyWorks(c: CreatureRuntime, e: PixelEvent, atMs: number): void {
  const isBash = e.tool_name !== null && BASH_TOOLS.has(e.tool_name);
  if (!heldByOtherSession(c, e)) busy(c, e.is_verify === true ? 'verifying' : 'working', e, atMs, toolTimeout(c, isBash));
}

/**
 * Who started an agy, read from its own line, never from the office's current controller: the office's model switch
 * (the controller), Claude Code's `agy -p`, or the user. The controller wins: an office started from inside Claude Code
 * passes CLAUDECODE on to the agy it launches.
 */
const agyRole = (agy: PixelAgy): 'controller' | 'claude' | 'own' => (agy.controller ? 'controller' : agy.from_claude ? 'claude' : 'own');

type AgySeat = ReturnType<typeof agyRole>;

/**
 * The seat an agy line goes to. A controller-marked conversation that first shows up while the controller seat works
 * (not waits) for another agy conversation that was heard from within NESTED_AGY_WINDOW_MS is an `agy -p` the
 * controller runs itself: it is the user's own agy from then on, so its Stop never ends the controller's turn. Decided
 * from the lines in order, so a replay decides the same.
 */
function agySeat(m: OfficeMachine, e: PixelEvent, agy: PixelAgy, atMs: number): AgySeat {
  const role = agyRole(agy);
  if (role !== 'controller' || e.session_id === null) return role;
  if (m.nestedAgy.has(e.session_id)) return 'own';
  const seat = fixed(m, 'opus').activity;
  const nested =
    seat !== null && seat.fromAgy && seat.state !== 'waiting_user' && seat.sessionId !== null && seat.sessionId !== e.session_id && atMs - seat.startedAtMs < NESTED_AGY_WINDOW_MS;
  if (!nested) return 'controller';
  m.nestedAgy.add(e.session_id);
  if (m.nestedAgy.size > STOPPED_SESSIONS_REMEMBERED) m.nestedAgy.delete(m.nestedAgy.values().next().value!);
  return 'own';
}

/**
 * Who an agy event is about. The controller: the controller seat, whose Stop is the main agent's. Started by Claude:
 * only the step of Claude's delegate. Otherwise the user's own agy: Hydrogen for a Hydrogen model, else Neon, finishing
 * like a delegate, and never over work another session (Claude's delegate call, another agy conversation) gave it. A
 * subagent's tool events carry its root conversation, so they stay with the same creature.
 */
function onAgyEvent(m: OfficeMachine, e: PixelEvent, agy: PixelAgy, role: AgySeat, atMs: number): void {
  if (role === 'controller') return e.event === 'Stop' ? onStop(m, e, atMs) : agyWorks(fixed(m, 'opus'), e, atMs);
  if (role === 'claude') return showAgyStep(m, e);
  const model = e.detected_model === 'hydrogen' ? 'hydrogen' : 'neon';
  const c = fixed(m, model);
  if (e.event !== 'Stop') {
    if (!busyInOtherSession(c, e)) agyWorks(c, e, atMs);
  } else if (c.activity?.sessionId === e.session_id) finishDelegate(m, model, agy.outcome ?? 'done', atMs, `agy:${e.session_id}:${e.ts}`);
}

/**
 * Any event of a session keeps it active. Its SessionEnd ends it, and so does the Stop of the
 * user's own agy (`endsAtStop`): each `agy -p` run is a new conversation that never sends SessionEnd, and a later event
 * of it adds it back. The controller's Stop does not: the controller seat now waits on that conversation.
 */
function trackSession(m: OfficeMachine, e: PixelEvent, atMs: number, endsAtStop = false): void {
  if (e.session_id === null || endedSilently(m, e)) return;
  const known = m.sessions.get(e.session_id);
  if (e.event === 'SessionEnd' || (endsAtStop && e.event === 'Stop')) m.sessions.delete(e.session_id);
  else m.sessions.set(e.session_id, { lastEventMs: Math.max(atMs, known?.lastEventMs ?? atMs) });
}

/** A main-agent Stop of a session that ended and did nothing since. */
const endedSilently = (m: OfficeMachine, e: PixelEvent) => e.event === 'Stop' && e.subagent === null && e.session_id !== null && m.endedSessions.has(e.session_id);

/** Applies one events.jsonl line at its own time. Unknown event names change nothing but `seq`. */
export function applyPixelEvent(m: OfficeMachine, e: PixelEvent): void {
  const atMs = Date.parse(e.ts);
  // A Stop whose wait is over by this event's time comes first, whatever the tick did: this event may cancel it.
  releaseHeldStops(m, atMs);
  // Codex's events are shaped like Claude Code's: its main agent works at the controller's seat, Opus's.
  if (e.codex !== null) m.codexHooked = true;
  const seat = e.antigravity && agySeat(m, e, e.antigravity, atMs);
  if (e.antigravity && seat) onAgyEvent(m, e, e.antigravity, seat, atMs);
  else if (Object.hasOwn(HANDLERS, e.event) && !isLateForStoppedSubagent(m, e)) HANDLERS[e.event](m, e, atMs);
  trackStoppedSession(m, e, atMs);
  // The agy that Claude started belongs to Claude's session, which already lists its project.
  if (seat !== 'claude') trackSession(m, e, atMs, seat === 'own');
  m.seq++;
}

/**
 * Koru's wait raised by agy once Claude Code (or Codex) is in control goes, with no history entry and no call: agy has no
 * SessionEnd, so nothing else would end it. A Claude turn's wait stays for Claude's own reply or SessionEnd, and agy's
 * work takes the seat from it anyway. Run after a switch and after the startup replay. One case still differs after a
 * restart: an agy wait raised while Claude Code was already in control stays until something else replaces it in the
 * running office, but a restart drops it. Returns whether anything changed.
 */
export function releaseStaleWait(m: OfficeMachine): boolean {
  const activity = fixed(m, 'opus').activity;
  if (activity?.state !== 'waiting_user' || !activity.fromAgy || agyModelOf(m.controller) !== null) return false;
  fixed(m, 'opus').activity = null;
  m.seq++;
  return true;
}

/** Ends every job and busy state whose deadline has passed. Returns whether anything changed. */
export function tickTimeouts(m: OfficeMachine, nowMs: number): boolean {
  // A call is no change to what the office shows: the store hands calls on by themselves.
  releaseHeldStops(m, nowMs);
  let changed = false;
  for (const job of [...m.backgroundJobs.values()]) {
    if (job.deadlineMs <= nowMs) changed = completeBackgroundJob(m, job.taskId, 'timed_out', job.deadlineMs) || changed;
  }
  for (const c of [...m.creatures.values()]) {
    if (!c.activity || c.activity.deadlineMs > nowMs) continue;
    if (c.subagent) endSubagent(m, c, 'timed_out', c.activity.deadlineMs);
    else finish(c, 'timed_out', c.activity.deadlineMs);
    changed = true;
  }
  for (const [id, session] of m.sessions) {
    if (session.lastEventMs + SESSION_TIMEOUT_MS > nowMs) continue;
    m.sessions.delete(id);
    changed = true;
  }
  if (changed) m.seq++;
  return changed;
}

/** Opus's quota running out brings Opus over, once per running out; under Claude Code it offers agy's Opus (M5). */
export function setQuotas(m: OfficeMachine, quotas: Readonly<Record<ModelId, NormalizedQuota>>, nowMs: number): void {
  const ranOut = m.quotas.opus.status !== 'exhausted' && quotas.opus.status === 'exhausted';
  m.quotas = quotas;
  const summary = m.controller === 'claude' ? QUOTA_OUT_SWITCH : QUOTA_OUT;
  if (ranOut) call(m, fixed(m, 'opus'), 'opus_exhausted', String(quotas.opus.resetsAtEpochMs ?? nowMs), nowMs, summary);
  m.seq++;
}

/**
 * Switches the controller and recomputes every quota from `inputs` with it, so Opus's source moves in the same step.
 * Koru's wait from agy goes with a switch to Claude Code (releaseStaleWait). `claude` is how Claude Code last started
 * from the menu; left out, it stays as it was.
 */
export function setController(m: OfficeMachine, controller: ControllerId, inputs: QuotaInputs, nowMs: number, claude = m.claude): void {
  m.controller = controller;
  m.claude = claude;
  releaseStaleWait(m);
  setQuotas(m, normalizeAllQuotas(inputs, nowMs, controller), nowMs);
}

/**
 * What `c` looks like (12/9 第 3 點): a subagent its own model, Sonnet until that is known; the controller's desk the
 * controller's model; any other desk the model its work runs on, else its own.
 */
function lookOf(m: OfficeMachine, c: CreatureRuntime): Look {
  if (c.subagent) return lookOfModel(c.subagent.actualModel ?? '') ?? 'sonnet';
  if (c.id === 'opus') return controllerLook(m.controller, m.claude);
  return lookOfModel(c.activity?.model ?? '') ?? c.id;
}

function snapshotOf(m: OfficeMachine, c: CreatureRuntime, nowMs: number): CreatureSnapshot {
  const quota = m.quotas[c.id];
  const activityState: ActivityState = c.activity?.state ?? 'idle';
  const state = quota.status === 'exhausted' ? 'exhausted' : activityState;
  return {
    instanceId: c.instanceId,
    id: c.id,
    look: lookOf(m, c),
    state,
    activityState,
    quota,
    countdownSec: countdownSec(quota, nowMs),
    // The bubble is the waiting cue, so an exhausted quota hides it like every other activity cue.
    bubble: state === 'waiting_user' ? '!' : null,
    project: c.project,
    task: c.activity ? (c.activity.step ?? c.activity.task) : null,
    toolName: c.activity?.toolName ?? null,
    startedAtEpochMs: c.activity?.startedAtMs ?? null,
    history: [...c.history],
    subagent: c.subagent && { ...c.subagent },
  };
}

/**
 * One room's office as the renderer draws it, less the room list the store adds. Call `tickTimeouts(nowMs)` first so
 * nothing past its deadline shows as busy.
 */
export function buildOfficeSnapshot(m: OfficeMachine, nowMs: number): Omit<OfficeSnapshot, 'rooms'> {
  return {
    seq: m.seq,
    generatedAtMs: nowMs,
    controller: m.controller,
    codexHooked: m.codexHooked,
    creatures: [...m.creatures.values()].map((c) => snapshotOf(m, c, nowMs)),
  };
}
