/**
 * The workflow board in the main process (M8): the one writer of `workflow.json` and of the rules file Claude Code
 * loads. The renderer only asks over IPC, and every argument it sends is checked here: an option a role does not offer,
 * or an agy model `agy models` does not list, is refused. It also watches the quotas for a weekly reset (D8) and the
 * written workflow for its expiry (D6), and raises the find-me calls for both. No Electron import: tests use temp dirs.
 */
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { displayPath } from '../../shared/data-paths.ts';
import { writeTextAtomic } from '../../shared/launcher.ts';
import { agyModelOf, type CodexAccount } from '../../shared/model-switch.ts';
import type { AgyModelEntry, ControllerId, FindMeCall } from '../../shared/types.ts';
import {
  BUILT_IN_TEMPLATES,
  EXPIRY_CHOICES,
  EXPIRY_NAMES,
  ROLE_OPTIONS,
  WATCHED_GROUPS,
  WORKFLOW_ROLES,
  agyModelOfOption,
  agyModelsIn,
  expiryDue,
  formatWorkflowFile,
  groupQuotas,
  matchTemplate,
  newCustomTemplate,
  optionLabel,
  optionQuota,
  parseAssignment,
  parseWorkflowFile,
  quotaResetCall,
  renderWorkflowRules,
  resetTimeOf,
  runnerNote,
  sameLowQuotas,
  statusOf,
  templateLabel,
  trackQuotaResets,
  weeklyReading,
  workflowExpiredCall,
  type ActiveWorkflow,
  type Expiry,
  type ExpiryChoice,
  type WorkflowBoardData,
  type WorkflowFile,
  type WorkflowQuotaInputs,
  type WorkflowResult,
  type WorkflowStatus,
  type WorkflowTemplate,
} from '../../shared/workflow.ts';

export interface WorkflowServiceDeps {
  /** `workflow.json`. */
  file: string;
  /** The rules file: `~/.claude/rules/pixel-office-workflow.md`, or the data dir's copy in isolated mode. */
  rulesFile: string;
  /** Folded to `~` in the path the board shows. */
  homeDir: string;
  /** Every model `agy models` lists (the fixture in isolated mode); none when it cannot be read. */
  agyModels(): Promise<{ all: AgyModelEntry[] }>;
  quotaInputs(): WorkflowQuotaInputs;
  controller(): ControllerId;
  /** Whether Codex is on PATH, and its login as last checked (第 4 點): a Codex option says why it may not run. */
  codexAccount(): CodexAccount;
  /** Absent (`--dump-state`): the service only reads; it never writes a file or raises a call. */
  notify?(calls: FindMeCall[]): void;
  /** The written workflow changed. */
  onStatus(status: WorkflowStatus): void;
  onError(error: unknown): void;
  now?: () => number;
  /** Minutes ahead of UTC at `ms`, for the times the rules file states. */
  utcOffsetMin?: (ms: number) => number;
  /** How often the reset and expiry checks run; 0: never on their own (tests call `check`). */
  checkMs?: number;
}

export interface WorkflowService {
  get(): Promise<WorkflowBoardData>;
  /** Writes the rules file, then `workflow.json`. Never throws: a refusal or a failed write is `{ ok: false }`. */
  apply(assignment: unknown, expiry: unknown): Promise<WorkflowResult>;
  /** Deletes the rules file, so new sessions follow CLAUDE.md again, and records that nothing is written. */
  disable(): Promise<WorkflowResult>;
  saveTemplate(assignment: unknown): Promise<WorkflowResult>;
  deleteTemplate(id: unknown): Promise<WorkflowResult>;
  status(): WorkflowStatus;
  /** Compares the quotas with the low ones remembered and the written workflow with the clock; raises what is due. */
  check(nowMs: number): void;
  close(): void;
}

export const WORKFLOW_TEXT = {
  badAssignment: '分工內容不合規定，沒有寫入',
  badExpiry: '期限不合規定，沒有寫入',
  notListed: (ids: string[]) => `agy 沒有列出 ${ids.join('、')}，沒有寫入`,
  noReset: (choice: ExpiryChoice) => `讀不到下次重置的時間，不能選「${EXPIRY_NAMES[choice]}」`,
  writeFailed: (code: string) => `寫不進規則檔（${code}），沒有寫入`,
  readBackFailed: (rollback: string) => `規則檔寫入後讀回來不一樣${rollback}`,
  saveFailed: (code: string) => `寫不進分工設定檔（${code}）`,
  /** What became of the rules file after a write that did not finish. */
  rolledBack: '，規則檔已改回原本的內容，請再寫一次',
  notRolledBack: '，而且規則檔改不回原本的內容：請再寫一次，或選「停用」',
  removeFailed: (code: string) => `刪不掉規則檔（${code}）`,
  backedUp: '（原檔另存成 workflow.json.bak）',
  rulesOrphaned: '規則檔還在，但分工設定檔沒有紀錄：Claude Code 仍照上次寫入的分工，請重新寫入或選「停用」',
  rulesMissing: '規則檔不見了：新的 session 會照 CLAUDE.md 的分工，按 Enter 可以重新寫入',
  tooMany: '自訂模板最多 9 個，請先刪掉一個',
  alreadyTemplate: (name: string) => `這個分工已經是模板「${name}」`,
  builtIn: '內建模板不能刪除',
  noSuchTemplate: '找不到這個模板',
  noAgy: 'agy 的模型清單讀不到，agy 的選項暫時不能寫入',
} as const;

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException)?.code ?? 'error';
const refuse = (error: string): WorkflowResult => ({ ok: false, error });

function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export function createWorkflowService({
  file: filePath,
  rulesFile,
  homeDir,
  agyModels,
  quotaInputs,
  controller,
  codexAccount,
  notify,
  onStatus,
  onError,
  now = Date.now,
  utcOffsetMin = (ms) => -new Date(ms).getTimezoneOffset(),
  checkMs = 1000,
}: WorkflowServiceDeps): WorkflowService {
  let loaded: { file: WorkflowFile; warning: string | null };
  let original: string | null = null;
  try {
    original = readText(filePath);
    loaded = parseWorkflowFile(original);
  } catch (error) {
    onError(error);
    loaded = parseWorkflowFile('{');
  }
  let file = loaded.file;
  /** Shown on the board until the user's next successful write. */
  let fileWarning = loaded.warning;
  // A file that did not parse cleanly is kept beside it before anything overwrites it; `--dump-state` writes nothing.
  if (notify && fileWarning !== null && original !== null) {
    try {
      writeTextAtomic(`${filePath}.bak`, original);
      fileWarning += WORKFLOW_TEXT.backedUp;
    } catch (error) {
      onError(error);
    }
  }

  const templates = (): WorkflowTemplate[] => [...BUILT_IN_TEMPLATES, ...file.custom];
  /** Saves `next` as the file; it becomes current only once on disk. */
  function save(next: WorkflowFile): void {
    writeTextAtomic(filePath, formatWorkflowFile(next));
    file = next;
  }
  /** A save the user asked for: once it lands, the file on disk is whole again. */
  function saveForUser(next: WorkflowFile): void {
    save(next);
    fileWarning = null;
  }

  async function board(): Promise<WorkflowBoardData> {
    const nowMs = now();
    const { all } = await agyModels();
    const listed = new Set(all.map((m) => m.id));
    const inputs = quotaInputs();
    const groups = groupQuotas(inputs, nowMs);
    const current = controller();
    const agyModel = agyModelOf(current);
    const codex = codexAccount();
    const rulesOnDisk = existsSync(rulesFile);
    const rulesWarning = file.active === null ? (rulesOnDisk ? WORKFLOW_TEXT.rulesOrphaned : null) : rulesOnDisk ? null : WORKFLOW_TEXT.rulesMissing;
    const warnings = [rulesWarning, fileWarning, all.length === 0 ? WORKFLOW_TEXT.noAgy : null].filter((w): w is string => w !== null);
    return {
      controllerLabel: current === 'codex' ? 'ChatGPT · Codex' : agyModel === null ? 'Claude Code' : `agy · ${all.find((m) => m.id === agyModel)?.name ?? agyModel}`,
      roles: WORKFLOW_ROLES.map((role) => ({
        role,
        options: ROLE_OPTIONS[role].map((o) => {
          const model = agyModelOfOption(o);
          const note = runnerNote(o.runner, codex);
          return { id: o.id, label: optionLabel(o), available: model === null || listed.has(model), quota: optionQuota(o.runner, current, groups, inputs.boundQuota, nowMs), note };
        }),
      })),
      active: file.active,
      templates: templates().map((t) => ({ id: t.id, label: templateLabel(t), builtIn: t.builtIn, assignment: t.assignment })),
      expiries: EXPIRY_CHOICES.map((choice) => ({ choice, atMs: choice === 'none' ? null : resetTimeOf(inputs, choice, nowMs) })),
      rulesPath: displayPath(rulesFile, homeDir),
      rulesOnDisk,
      warning: warnings.length === 0 ? null : warnings.join('；'),
    };
  }

  const done = async (): Promise<WorkflowResult> => ({ ok: true, data: await board() });

  async function apply(rawAssignment: unknown, rawExpiry: unknown): Promise<WorkflowResult> {
    const assignment = parseAssignment(rawAssignment);
    if (!assignment) return refuse(WORKFLOW_TEXT.badAssignment);
    if (typeof rawExpiry !== 'string' || !EXPIRY_CHOICES.includes(rawExpiry as ExpiryChoice)) return refuse(WORKFLOW_TEXT.badExpiry);
    const choice = rawExpiry as ExpiryChoice;
    const { all } = await agyModels();
    const listed = new Set(all.map((m) => m.id));
    const missing = agyModelsIn(assignment).filter((id) => !listed.has(id));
    if (missing.length > 0) return refuse(WORKFLOW_TEXT.notListed(missing));
    const nowMs = now();
    let expiry: Expiry = { kind: 'none' };
    if (choice !== 'none') {
      const atMs = resetTimeOf(quotaInputs(), choice, nowMs);
      if (atMs === null) return refuse(WORKFLOW_TEXT.noReset(choice));
      expiry = { kind: 'until-reset', group: choice, atMs };
    }
    const template = matchTemplate(assignment, templates());
    const active: ActiveWorkflow = { assignment, templateId: template?.id ?? null, expiry, appliedAtMs: nowMs };
    const text = renderWorkflowRules({ active, templateName: template?.builtIn ? template.name : null, utcOffsetMin: utcOffsetMin(nowMs) });
    let previous: string | null;
    try {
      previous = readText(rulesFile);
      writeTextAtomic(rulesFile, text);
    } catch (error) {
      // The write is atomic: the old rules file, if any, is still whole.
      onError(error);
      return refuse(WORKFLOW_TEXT.writeFailed(codeOf(error)));
    }
    /** Puts the rules file back as it was, so it never says what workflow.json does not: a rollback text for the error. */
    const rollBack = (): string => {
      try {
        if (previous === null) rmSync(rulesFile, { force: true });
        else writeTextAtomic(rulesFile, previous);
        return WORKFLOW_TEXT.rolledBack;
      } catch (error) {
        onError(error);
        return WORKFLOW_TEXT.notRolledBack;
      }
    };
    let readBack: string | null;
    try {
      readBack = readText(rulesFile);
    } catch (error) {
      onError(error);
      readBack = null;
    }
    if (readBack !== text) return refuse(WORKFLOW_TEXT.readBackFailed(rollBack()));
    try {
      saveForUser({ ...file, active, expiryNoticeSent: false });
    } catch (error) {
      onError(error);
      return refuse(`${WORKFLOW_TEXT.saveFailed(codeOf(error))}${rollBack()}`);
    }
    onStatus(statusOf(file));
    return done();
  }

  async function disable(): Promise<WorkflowResult> {
    // workflow.json first: if the rules file then stays, the board says so (rulesOrphaned) instead of claiming it is off.
    try {
      saveForUser({ ...file, active: null, expiryNoticeSent: false });
    } catch (error) {
      onError(error);
      return refuse(WORKFLOW_TEXT.saveFailed(codeOf(error)));
    }
    onStatus(statusOf(file));
    try {
      rmSync(rulesFile, { force: true });
    } catch (error) {
      onError(error);
      return refuse(WORKFLOW_TEXT.removeFailed(codeOf(error)));
    }
    return done();
  }

  async function saveTemplate(rawAssignment: unknown): Promise<WorkflowResult> {
    const assignment = parseAssignment(rawAssignment);
    if (!assignment) return refuse(WORKFLOW_TEXT.badAssignment);
    const same = matchTemplate(assignment, templates());
    if (same) return refuse(WORKFLOW_TEXT.alreadyTemplate(templateLabel(same)));
    const template = newCustomTemplate(file.custom, assignment, new Date(now()));
    if (!template) return refuse(WORKFLOW_TEXT.tooMany);
    try {
      saveForUser({ ...file, custom: [...file.custom, template] });
    } catch (error) {
      onError(error);
      return refuse(WORKFLOW_TEXT.saveFailed(codeOf(error)));
    }
    return done();
  }

  async function deleteTemplate(id: unknown): Promise<WorkflowResult> {
    if (BUILT_IN_TEMPLATES.some((t) => t.id === id)) return refuse(WORKFLOW_TEXT.builtIn);
    if (!file.custom.some((t) => t.id === id)) return refuse(WORKFLOW_TEXT.noSuchTemplate);
    // The written workflow stays; it no longer has a template's name. The rules file never named a saved template.
    const active = file.active && file.active.templateId === id ? { ...file.active, templateId: null } : file.active;
    try {
      saveForUser({ ...file, custom: file.custom.filter((t) => t.id !== id), active });
    } catch (error) {
      onError(error);
      return refuse(WORKFLOW_TEXT.saveFailed(codeOf(error)));
    }
    onStatus(statusOf(file));
    return done();
  }

  function check(nowMs: number): void {
    if (!notify) return;
    const inputs = quotaInputs();
    const readings = Object.fromEntries(WATCHED_GROUPS.map((g) => [g, weeklyReading(inputs, g)]));
    const { low, resets } = trackQuotaResets(file.lowQuotas, readings, nowMs);
    const calls = resets.map((g) => quotaResetCall(g, file.lowQuotas[g]!, nowMs));
    const expired = expiryDue(file, nowMs);
    if (expired) calls.push(workflowExpiredCall(file.active!, nowMs));
    if (expired || !sameLowQuotas(low, file.lowQuotas)) {
      try {
        save({ ...file, lowQuotas: low, expiryNoticeSent: file.expiryNoticeSent || expired });
      } catch (error) {
        // Kept in memory, so the notice still goes out once; a restart may repeat it.
        onError(error);
        file = { ...file, lowQuotas: low, expiryNoticeSent: file.expiryNoticeSent || expired };
      }
    }
    if (calls.length > 0) notify(calls);
  }

  const timer = notify && checkMs > 0 ? setInterval(() => check(now()), checkMs) : undefined;

  return {
    get: board,
    apply: (assignment, expiry) => apply(assignment, expiry).catch((error: unknown) => (onError(error), refuse(WORKFLOW_TEXT.writeFailed(codeOf(error))))),
    disable: () => disable().catch((error: unknown) => (onError(error), refuse(WORKFLOW_TEXT.removeFailed(codeOf(error))))),
    saveTemplate: (assignment) => saveTemplate(assignment).catch((error: unknown) => (onError(error), refuse(WORKFLOW_TEXT.saveFailed(codeOf(error))))),
    deleteTemplate: (id) => deleteTemplate(id).catch((error: unknown) => (onError(error), refuse(WORKFLOW_TEXT.saveFailed(codeOf(error))))),
    status: () => statusOf(file),
    check,
    close: () => clearInterval(timer),
  };
}
