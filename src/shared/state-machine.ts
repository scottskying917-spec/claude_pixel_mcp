/**
 * The office's six states (plan 4.4, corrections C2 and 14), driven by `events.jsonl` lines.
 *
 * Every deadline counts from the event's own `ts`, never from the clock at apply time. Replaying an old
 * `events.jsonl` and then calling `tickTimeouts(now)` therefore ends everything that would have timed out
 * meanwhile: opening the window never shows a zombie.
 */
import type { PixelEvent, PixelSubagent } from './formats.ts';
import { AGENT_TOOLS, BASH_TOOLS, isVerifyCommand } from './model-detector.ts';
import { UNKNOWN_QUOTA, countdownSec, normalizeAllQuotas, type QuotaInputs } from './quota-normalizer.ts';
import {
  DELEGATE_MODELS,
  MODEL_IDS,
  type ActivityState,
  type ControllerId,
  type CreatureSnapshot,
  type DelegateModel,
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
} as const;

export const HISTORY_LENGTH = 5;
/** Notifications that mean Claude is waiting on the user. */
const WAITING_NOTIFICATIONS: ReadonlySet<string | null> = new Set(['permission_prompt', 'idle_prompt']);

type BusyState = Exclude<ActivityState, 'idle'>;

export interface Activity {
  state: BusyState;
  startedAtMs: number;
  deadlineMs: number;
  sessionId: string | null;
  task: string | null;
  commandPreview: string | null;
  toolName: string | null;
}

export interface CreatureRuntime {
  instanceId: string;
  id: ModelId;
  /** Null means idle. */
  activity: Activity | null;
  project: string | null;
  history: TaskHistoryEntry[];
  subagent: SubagentInfo | null;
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

/** A subagent that sent SubagentStop, and the Sonnet seat's history entry for it. */
export interface StoppedSubagent {
  agentType: string | null;
  entry: TaskHistoryEntry;
}

/** How many stopped subagents the office remembers, to ignore their late events. */
export const STOPPED_SUBAGENTS_REMEMBERED = 64;

export interface OfficeMachine {
  /** Keyed by instance id; the five fixed creatures come first. */
  creatures: Map<string, CreatureRuntime>;
  /** Keyed by background task id. */
  backgroundJobs: Map<string, BackgroundJob>;
  /**
   * Keyed by agent id, oldest first. Async hooks can append a subagent's last tool call, or the PostToolUse(Agent)
   * that launched it, after its SubagentStop; those must not bring it back.
   */
  stoppedSubagents: Map<string, StoppedSubagent>;
  quotas: Readonly<Record<ModelId, NormalizedQuota>>;
  /** Decides where Opus's quota comes from; change it only through `setController`. */
  controller: ControllerId;
  /** Grows with every change, so a listener can skip a snapshot it already has. */
  seq: number;
}

export const fixedInstanceId = (id: ModelId) => `model:${id}`;
export const subagentInstanceId = (agentId: string) => `subagent:${agentId}`;

const newCreature = (instanceId: string, id: ModelId, subagent: SubagentInfo | null): CreatureRuntime => ({
  instanceId,
  id,
  activity: null,
  project: null,
  history: [],
  subagent,
});

export function createOfficeMachine(): OfficeMachine {
  return {
    creatures: new Map(MODEL_IDS.map((id) => [fixedInstanceId(id), newCreature(fixedInstanceId(id), id, null)])),
    backgroundJobs: new Map(),
    stoppedSubagents: new Map(),
    quotas: Object.fromEntries(MODEL_IDS.map((id) => [id, UNKNOWN_QUOTA])) as Record<ModelId, NormalizedQuota>,
    controller: 'claude',
    seq: 0,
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

/** Waiting on the user ends only with the same session's next event (plan 4.4); other sessions leave it be. */
const heldByOtherSession = (c: CreatureRuntime, e: PixelEvent) => c.activity?.state === 'waiting_user' && busyInOtherSession(c, e);

function busy(c: CreatureRuntime, state: BusyState, e: PixelEvent, atMs: number, timeoutMs: number): void {
  c.activity = {
    state,
    startedAtMs: atMs,
    deadlineMs: atMs + timeoutMs,
    sessionId: e.session_id,
    task: e.summary,
    commandPreview: e.command_preview,
    toolName: e.tool_name,
  };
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
  record(c, { ts: iso(atMs), summary: c.activity.task ?? c.activity.state, outcome });
  c.activity = null;
}

const subagentSummary = (agentType: string | null, actualModel: string | null) => `${agentType ?? 'subagent'}${actualModel ? ` (${actualModel})` : ''}`;

/** A subagent leaves the office; the Sonnet seat keeps its result. Returns that history entry. */
function endSubagent(m: OfficeMachine, c: CreatureRuntime, outcome: TaskHistoryEntry['outcome'], atMs: number): TaskHistoryEntry {
  const seat = fixed(m, 'sonnet');
  const { agentType, actualModel } = c.subagent!;
  const entry = { ts: iso(atMs), summary: subagentSummary(agentType, actualModel), outcome };
  record(seat, entry);
  seat.project = c.project ?? seat.project;
  m.creatures.delete(c.instanceId);
  return entry;
}

function rememberStopped(m: OfficeMachine, agentId: string, stopped: StoppedSubagent): void {
  m.stoppedSubagents.delete(agentId);
  m.stoppedSubagents.set(agentId, stopped);
  if (m.stoppedSubagents.size > STOPPED_SUBAGENTS_REMEMBERED) m.stoppedSubagents.delete(m.stoppedSubagents.keys().next().value!);
}

/** A resolvedModel that arrives after SubagentStop names the model in that subagent's history entry. */
function nameStoppedSubagent(m: OfficeMachine, stopped: StoppedSubagent, resolvedModel: string | null): void {
  const history = fixed(m, 'sonnet').history;
  const i = history.indexOf(stopped.entry);
  if (resolvedModel === null || i < 0) return;
  stopped.entry = { ...stopped.entry, summary: subagentSummary(stopped.agentType, resolvedModel) };
  history[i] = stopped.entry;
}

// ---- Delegation ----

const delegateOf = (e: PixelEvent): DelegateModel | null =>
  e.tool_name !== null && BASH_TOOLS.has(e.tool_name) && DELEGATE_MODELS.includes(e.detected_model as DelegateModel) ? (e.detected_model as DelegateModel) : null;

/** A delegated call ended; the delegate stays busy while any of its background jobs still runs. */
function finishDelegate(m: OfficeMachine, model: DelegateModel, outcome: TaskHistoryEntry['outcome'], atMs: number): void {
  const creature = fixed(m, model);
  if ([...m.backgroundJobs.values()].some((j) => j.model === model)) {
    if (creature.activity) record(creature, { ts: iso(atMs), summary: creature.activity.task ?? 'working', outcome });
    return;
  }
  finish(creature, outcome, atMs);
}

/** Ends a background job. U2 calls this when the job's output file is complete. Returns whether the job was running. */
export function completeBackgroundJob(m: OfficeMachine, taskId: string, outcome: 'done' | 'timed_out', atMs: number): boolean {
  const job = m.backgroundJobs.get(taskId);
  if (!job) return false;
  m.backgroundJobs.delete(taskId);
  finishDelegate(m, job.model, outcome, atMs);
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
    busy(fixed(m, delegate), 'working', e, atMs, TIMEOUT_MS.work[delegate]);
    state = 'delegating';
    timeoutMs = e.run_in_background ? TIMEOUT_MS.backgroundDelegating : TIMEOUT_MS.work[delegate];
  } else if (AGENT_TOOLS.has(tool)) {
    state = 'delegating';
    timeoutMs = TIMEOUT_MS.work.sonnet;
  } else {
    // Lines from before `is_verify` only have the 120-character preview to go on.
    const verifies = isBash ? (e.is_verify ?? isVerifyCommand(e.command_preview ?? '')) : tool === 'Skill' && /verif/i.test(e.command_preview ?? '');
    state = verifies ? 'verifying' : restingState(caller);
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
    if (!target.activity) busy(target, 'working', e, atMs, TIMEOUT_MS.work[delegate]);
    target.activity!.deadlineMs = Math.max(target.activity!.deadlineMs, deadlineMs);
    return; // The caller keeps delegating until its next tool or its short timeout.
  }
  if (delegate) finishDelegate(m, delegate, e.rate_limited ? 'rate_limited' : 'done', atMs);
  const stopped = e.launched_agent_id ? m.stoppedSubagents.get(e.launched_agent_id) : undefined;
  if (stopped) nameStoppedSubagent(m, stopped, e.resolved_model);
  else if (e.launched_agent_id) {
    // SubagentStart came first without a model; resolvedModel joins on agentId (correction C2).
    const sub = subagentCreature(m, { agent_id: e.launched_agent_id, agent_type: null, model: e.resolved_model });
    sub.subagent!.actualModel = e.resolved_model ?? sub.subagent!.actualModel;
    if (!sub.activity) busy(sub, restingState(sub), e, atMs, TIMEOUT_MS.work.sonnet);
  }
  if (!heldByOtherSession(caller, e)) busy(caller, restingState(caller), e, atMs, TIMEOUT_MS.work[caller.id]);
}

function waitForUser(m: OfficeMachine, e: PixelEvent, atMs: number): void {
  const caller = callerOf(m, e);
  if (caller.activity?.state !== 'waiting_user') busy(caller, 'waiting_user', e, atMs, TIMEOUT_MS.waitingUser);
}

/** A session's turn or session ended: its caller goes idle, unless the caller is busy for another session. */
function finishOwnWork(m: OfficeMachine, e: PixelEvent, atMs: number): void {
  const caller = callerOf(m, e);
  if (!busyInOtherSession(caller, e)) finish(caller, 'done', atMs);
}

/** Main-agent turn end. An async subagent may still run (Stop can precede SubagentStop), so subagents are left alone. */
function onStop(m: OfficeMachine, e: PixelEvent, atMs: number): void {
  reconcileJobs(m, callerOf(m, e).instanceId, e, atMs);
  finishOwnWork(m, e, atMs);
}

/** A continued subagent starts again under the same agent id, so it is no longer stopped. */
function onSubagentStart(m: OfficeMachine, e: PixelEvent, atMs: number): void {
  if (!e.subagent) return;
  m.stoppedSubagents.delete(e.subagent.agent_id);
  const sub = subagentCreature(m, e.subagent);
  busy(sub, restingState(sub), e, atMs, TIMEOUT_MS.work.sonnet);
}

function onSubagentStop(m: OfficeMachine, e: PixelEvent, atMs: number): void {
  if (!e.subagent) return;
  const sub = subagentCreature(m, e.subagent);
  reconcileJobs(m, sub.instanceId, e, atMs);
  rememberStopped(m, e.subagent.agent_id, { agentType: sub.subagent!.agentType, entry: endSubagent(m, sub, 'done', atMs) });
}

/** A late event from a subagent that already sent SubagentStop; only a new SubagentStart brings it back. */
const isLateForStoppedSubagent = (m: OfficeMachine, e: PixelEvent) =>
  e.subagent !== null && e.event !== 'SubagentStart' && m.stoppedSubagents.has(e.subagent.agent_id);

/** `emit activity`: a state set by hand, with the creature's own work timeout. Quota alone decides `exhausted`. */
function onActivity(m: OfficeMachine, e: PixelEvent, atMs: number): void {
  if (!e.detected_model || !e.state || e.state === 'exhausted') return;
  const c = fixed(m, e.detected_model);
  if (e.state === 'idle') finish(c, 'done', atMs);
  else busy(c, e.state, e, atMs, e.state === 'waiting_user' ? TIMEOUT_MS.waitingUser : TIMEOUT_MS.work[c.id]);
}

const HANDLERS: Readonly<Record<string, (m: OfficeMachine, e: PixelEvent, atMs: number) => void>> = {
  PreToolUse: onPreToolUse,
  PostToolUse: onPostToolUse,
  PermissionRequest: waitForUser,
  Notification: (m, e, atMs) => {
    if (WAITING_NOTIFICATIONS.has(e.notification_type)) waitForUser(m, e, atMs);
  },
  Stop: onStop,
  SubagentStart: onSubagentStart,
  SubagentStop: onSubagentStop,
  SessionEnd: finishOwnWork,
  Activity: onActivity,
};

/** Applies one events.jsonl line at its own time. Unknown event names change nothing but `seq`. */
export function applyPixelEvent(m: OfficeMachine, e: PixelEvent): void {
  if (Object.hasOwn(HANDLERS, e.event) && !isLateForStoppedSubagent(m, e)) HANDLERS[e.event](m, e, Date.parse(e.ts));
  m.seq++;
}

/** Ends every job and busy state whose deadline has passed. Returns whether anything changed. */
export function tickTimeouts(m: OfficeMachine, nowMs: number): boolean {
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
  if (changed) m.seq++;
  return changed;
}

export function setQuotas(m: OfficeMachine, quotas: Readonly<Record<ModelId, NormalizedQuota>>): void {
  m.quotas = quotas;
  m.seq++;
}

/** Switches the controller and recomputes every quota from `inputs` with it, so Opus's source moves in the same step. */
export function setController(m: OfficeMachine, controller: ControllerId, inputs: QuotaInputs, nowMs: number): void {
  m.controller = controller;
  setQuotas(m, normalizeAllQuotas(inputs, nowMs, controller));
}

function snapshotOf(c: CreatureRuntime, quota: NormalizedQuota, nowMs: number): CreatureSnapshot {
  const activityState: ActivityState = c.activity?.state ?? 'idle';
  const state = quota.status === 'exhausted' ? 'exhausted' : activityState;
  return {
    instanceId: c.instanceId,
    id: c.id,
    state,
    activityState,
    quota,
    countdownSec: countdownSec(quota, nowMs),
    // The bubble is the waiting cue, so an exhausted quota hides it like every other activity cue.
    bubble: state === 'waiting_user' ? '!' : null,
    project: c.project,
    task: c.activity?.task ?? null,
    commandPreview: c.activity?.commandPreview ?? null,
    toolName: c.activity?.toolName ?? null,
    startedAtEpochMs: c.activity?.startedAtMs ?? null,
    history: [...c.history],
    subagent: c.subagent && { ...c.subagent },
  };
}

/** What the renderer draws. Call `tickTimeouts(nowMs)` first so nothing past its deadline shows as busy. */
export function buildOfficeSnapshot(m: OfficeMachine, nowMs: number): OfficeSnapshot {
  return {
    seq: m.seq,
    generatedAtMs: nowMs,
    controller: m.controller,
    creatures: [...m.creatures.values()].map((c) => snapshotOf(c, m.quotas[c.id], nowMs)),
  };
}
