/**
 * The workflow board window (M8 D10): which keys open and drive it, its states, and its text. Like the file cabinet it
 * never takes focus or the mouse, so the scene's single keydown handler feeds it every key while it is open. Changes
 * stay a draft until Enter writes them; main writes the rules file, and the board only asks over IPC.
 */
import {
  EXPIRY_CHOICES,
  EXPIRY_NAMES,
  ROLE_NAMES,
  STANDARD_ASSIGNMENT,
  WORKFLOW_ROLES,
  expiryChoiceOf,
  expiryNote,
  optionOf,
  pausedText,
  quotaText,
  sameAssignment,
  shortName,
  shortTime,
  type Assignment,
  type ExpiryChoice,
  type OptionView,
  type WorkflowBoardData,
  type WorkflowBoardDump,
  type WorkflowResult,
  type WorkflowRole,
} from '../shared/workflow.ts';
import { hasModifier, isConfirm, type KeyInput } from './model-switch-menu.ts';

export type WorkflowBoardApi = Pick<Window['pixelApi'], 'getWorkflow' | 'applyWorkflow' | 'disableWorkflow' | 'saveWorkflowTemplate' | 'deleteWorkflowTemplate'>;
export type BoardAction = 'up' | 'down' | 'left' | 'right' | 'confirm' | 'save' | 'delete' | 'close';

/** The cursor's rows, top to bottom: one per role, then the template row, the expiry row and the row that turns the rules file off. */
export type BoardRow = WorkflowRole | 'template' | 'expiry' | 'off';
export const BOARD_ROWS: readonly BoardRow[] = [...WORKFLOW_ROLES, 'template', 'expiry', 'off'];
const TEMPLATE_ROW = BOARD_ROWS.indexOf('template');
const EXPIRY_ROW = BOARD_ROWS.indexOf('expiry');

export const BOARD_TEXT = {
  title: '分工板',
  about: '決定多模型分工裡每個席位由誰做；寫入後，新開的 Claude Code 照它分工',
  loading: '讀取分工…',
  loadFailed: '讀不到分工板',
  never: '還沒寫入過（照 CLAUDE.md 的分工）',
  unrecorded: '沒有紀錄（規則檔還在）',
  off: '停用',
  offValue: '刪掉規則檔，回到 CLAUDE.md 的分工',
  disabled: '已停用：規則檔刪掉了，新的 session 會照 CLAUDE.md 的分工',
  mixed: '自訂分工',
  unsaved: '草稿未寫入',
  controller: (label: string) => `${label}（用門口的電腦切換）${label === 'Claude Code' ? '' : `：${label.startsWith('agy') ? 'agy' : 'Codex'} 不讀這份分工`}`,
  unlisted: '（agy 沒有列出）',
  noReset: '（讀不到重置時間）',
  pausedWarning: '這個選項的額度用完了：仍可寫入，但 Claude 會先照額度備援改用下一順位',
  noteWarning: '這個選項現在用不了：仍可寫入，但要先到控制台（或 M 選單的「新增模型」）安裝、登入，Claude 才叫得動它',
  written: (path: string) => `已寫入。新的 session 才會照新分工；目前的 session 請它重讀 ${path}`,
  applied: (name: string) => `已把「${name}」放進草稿：選好期限後按 Enter 寫入`,
  restored: '已放入標準分工：按 Enter 寫入就改回來',
  savedAs: (name: string) => `已存成模板「${name}」`,
  deleted: (name: string) => `已刪除模板「${name}」`,
  builtIn: '內建模板不能刪除',
  busy: '處理中…',
  roleHint: '↑↓ 選擇 · ←→ 換選項 · Enter 寫入 · S 存成模板 · Esc 關閉（未寫入的變更會捨棄）',
  templateHint: '←→ 選模板 · Enter 套用到草稿 · S 存成模板 · Delete 刪除自訂模板 · Esc 關閉',
  expiryHint: '←→ 選期限 · Enter 寫入 · Esc 關閉（未寫入的變更會捨棄）',
  offHint: 'Enter 停用 · Esc 關閉',
  failedHint: 'Esc 關閉',
} as const;

/** The draft over the data main sent: what is shown, and what Enter would write. */
interface Draft {
  data: WorkflowBoardData;
  assignment: Assignment;
  expiry: ExpiryChoice;
  /** Index into `BOARD_ROWS`. */
  row: number;
  /** Index into `data.templates`: the template row's cursor. */
  template: number;
  error: string | null;
  notice: string | null;
}

/**
 * `loading` waits for the board asked for by request number `request`, so a late reply to a closed window is dropped;
 * `restore` (the expiry notice) starts the draft on the standard workflow. `busy` waits for a write, a save or a delete
 * and ignores every key, so the reply always finds it.
 */
export type BoardState =
  | { kind: 'closed' }
  | { kind: 'loading'; request: number; restore: boolean }
  | { kind: 'failed'; error: string }
  | ({ kind: 'ready' } & Draft)
  | ({ kind: 'busy'; request: number; op: BoardOp } & Draft);

type BoardOp = 'apply' | 'disable' | 'save' | 'delete';

/** With the board closed: Enter or Space next to it, standing still. Never a letter (D9). */
export const opensBoard = (e: KeyInput, atBoard: boolean): boolean => atBoard && !e.repeat && !hasModifier(e) && isConfirm(e);

// A Map, so no key can find a prototype entry. `code` catches the key with a Chinese IME on, where `key` reads `Process`.
const MOVES: ReadonlyMap<string, BoardAction> = new Map([
  ['ArrowUp', 'up'],
  ['ArrowDown', 'down'],
  ['ArrowLeft', 'left'],
  ['ArrowRight', 'right'],
]);
const isNamed = (e: KeyInput, name: string) => e.key === name || e.code === name;

/** With the board open: arrows move, held or not; the other actions take one press each. */
export function boardKeyAction(e: KeyInput): BoardAction | null {
  if (hasModifier(e)) return null;
  const move = MOVES.get(e.key) ?? MOVES.get(e.code);
  if (move) return move;
  if (e.repeat) return null;
  if (isConfirm(e)) return 'confirm';
  if (isNamed(e, 'Escape')) return 'close';
  if (e.key === 's' || e.key === 'S' || e.code === 'KeyS') return 'save';
  if (isNamed(e, 'Delete')) return 'delete';
  return null;
}

const wrap = (n: number, length: number) => ((n % length) + length) % length;
const clamp = (n: number, max: number) => Math.min(Math.max(0, n), Math.max(0, max));
const rowOf = (d: Pick<Draft, 'row'>) => BOARD_ROWS[d.row];
const optionsOf = (d: Pick<Draft, 'data'>, role: WorkflowRole): OptionView[] => d.data.roles.find((r) => r.role === role)!.options;

/** What is written now, or the standard workflow before the first write. */
const writtenOf = (data: WorkflowBoardData) => ({ assignment: data.active?.assignment ?? STANDARD_ASSIGNMENT, expiry: data.active ? expiryChoiceOf(data.active.expiry) : ('none' as ExpiryChoice) });
const templateIndex = (data: WorkflowBoardData, a: Assignment) => Math.max(0, data.templates.findIndex((t) => sameAssignment(t.assignment, a)));

/** A fresh draft of what is written, keeping the row; `restore` puts the standard workflow in it, on the expiry row. */
function draftOf(data: WorkflowBoardData, restore: boolean, row = 0): Draft {
  if (restore) return { data, assignment: STANDARD_ASSIGNMENT, expiry: 'none', row: EXPIRY_ROW, template: templateIndex(data, STANDARD_ASSIGNMENT), error: null, notice: BOARD_TEXT.restored };
  const { assignment, expiry } = writtenOf(data);
  return { data, assignment, expiry, row, template: templateIndex(data, assignment), error: null, notice: null };
}

export const isDirty = (d: Pick<Draft, 'data' | 'assignment' | 'expiry'>): boolean => {
  const written = writtenOf(d.data);
  return d.data.active === null || !sameAssignment(d.assignment, written.assignment) || d.expiry !== written.expiry;
};

/** The next option of `role` that can be written, from the one in the draft (which may not be listed by agy). */
function nextOption(d: Draft, role: WorkflowRole, step: 1 | -1): Assignment {
  const offered = optionsOf(d, role).filter((o) => o.available);
  if (offered.length === 0) return d.assignment;
  const at = offered.findIndex((o) => o.id === d.assignment[role]);
  const next = offered[at < 0 ? (step === 1 ? 0 : offered.length - 1) : wrap(at + step, offered.length)];
  return { ...d.assignment, [role]: next.id };
}

type BoardEvent =
  | { type: 'open'; request: number; restore: boolean }
  | { type: 'loaded'; request: number; data: WorkflowBoardData }
  | { type: 'load-failed'; request: number; error: string }
  | { type: 'key'; action: BoardAction; request: number }
  | { type: 'done'; request: number; result: WorkflowResult };

function reduce(state: BoardState, event: BoardEvent): BoardState {
  switch (event.type) {
    case 'open':
      return state.kind === 'closed' ? { kind: 'loading', request: event.request, restore: event.restore } : state;
    case 'loaded':
      return state.kind === 'loading' && state.request === event.request ? { kind: 'ready', ...draftOf(event.data, state.restore) } : state;
    case 'load-failed':
      return state.kind === 'loading' && state.request === event.request ? { kind: 'failed', error: event.error } : state;
    case 'done':
      return state.kind === 'busy' && state.request === event.request ? onDone(state, event.result) : state;
    case 'key':
      if (state.kind === 'ready') return onKey(state, event.action, event.request);
      return (state.kind === 'failed' || state.kind === 'loading') && event.action === 'close' ? { kind: 'closed' } : state;
  }
}

function onKey(state: Extract<BoardState, { kind: 'ready' }>, action: BoardAction, request: number): BoardState {
  const row = rowOf(state);
  const quiet = { error: null, notice: null };
  switch (action) {
    case 'close':
      return { kind: 'closed' };
    case 'up':
    case 'down':
      return { ...state, row: clamp(state.row + (action === 'down' ? 1 : -1), BOARD_ROWS.length - 1) };
    case 'left':
    case 'right': {
      const step = action === 'right' ? 1 : -1;
      if (row === 'off') return state;
      if (row === 'template') return { ...state, ...quiet, template: wrap(state.template + step, state.data.templates.length) };
      if (row === 'expiry') return { ...state, ...quiet, expiry: EXPIRY_CHOICES[wrap(EXPIRY_CHOICES.indexOf(state.expiry) + step, EXPIRY_CHOICES.length)] };
      return { ...state, ...quiet, assignment: nextOption(state, row, step) };
    }
    case 'confirm': {
      if (row === 'off') return { ...state, ...quiet, kind: 'busy', request, op: 'disable' };
      if (row !== 'template') return { ...state, ...quiet, kind: 'busy', request, op: 'apply' };
      const template = state.data.templates[state.template];
      return { ...state, assignment: template.assignment, row: EXPIRY_ROW, error: null, notice: BOARD_TEXT.applied(template.label) };
    }
    case 'save':
      return { ...state, ...quiet, kind: 'busy', request, op: 'save' };
    case 'delete': {
      if (row !== 'template') return state;
      return state.data.templates[state.template].builtIn ? { ...state, notice: null, error: BOARD_TEXT.builtIn } : { ...state, ...quiet, kind: 'busy', request, op: 'delete' };
    }
  }
}

function onDone(state: Extract<BoardState, { kind: 'busy' }>, result: WorkflowResult): BoardState {
  const { kind: _kind, request: _request, op, ...draft } = state;
  if (!result.ok) return { kind: 'ready', ...draft, error: result.error };
  const { data } = result;
  switch (op) {
    case 'apply':
      return { kind: 'ready', ...draftOf(data, false, state.row), notice: BOARD_TEXT.written(data.rulesPath) };
    case 'disable':
      return { kind: 'ready', ...draftOf(data, false, state.row), notice: BOARD_TEXT.disabled };
    case 'save': {
      // The new template is the last one: the cursor moves onto it.
      const template = data.templates.length - 1;
      return { kind: 'ready', ...draft, data, template, row: TEMPLATE_ROW, notice: BOARD_TEXT.savedAs(data.templates[template].label) };
    }
    case 'delete':
      return { kind: 'ready', ...draft, data, template: clamp(state.template, data.templates.length - 1), notice: BOARD_TEXT.deleted(state.data.templates[state.template].label) };
  }
}

function dumpBoard(state: BoardState): WorkflowBoardDump | null {
  if (state.kind === 'closed') return null;
  const empty: WorkflowBoardDump = { loading: state.kind === 'loading', row: null, draft: null, expiry: null, template: null, draftTemplate: null, dirty: false, busy: false, error: null, notice: null };
  if (state.kind === 'loading') return empty;
  if (state.kind === 'failed') return { ...empty, error: state.error };
  const draftTemplate = state.data.templates.find((t) => sameAssignment(t.assignment, state.assignment))?.id ?? null;
  return {
    ...empty,
    row: rowOf(state),
    draft: { ...state.assignment },
    expiry: state.expiry,
    template: state.data.templates[state.template]?.id ?? null,
    draftTemplate,
    dirty: isDirty(state),
    busy: state.kind === 'busy',
    error: state.error,
    notice: state.notice,
  };
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Runs the board over the IPC; `show` gets every new state. */
export class WorkflowBoard {
  private readonly api: WorkflowBoardApi;
  private readonly show: (state: BoardState) => void;
  private state: BoardState = { kind: 'closed' };
  /** Numbers every request, so only the newest reply is taken. */
  private requests = 0;

  constructor(api: WorkflowBoardApi, show: (state: BoardState) => void) {
    this.api = api;
    this.show = show;
  }

  get isOpen(): boolean {
    return this.state.kind !== 'closed';
  }

  /** What `state()` reports: null while closed. */
  dump(): WorkflowBoardDump | null {
    return dumpBoard(this.state);
  }

  /** Opens the board on a fresh read from main; `restore` (the expiry notice) starts on the standard workflow. */
  open(restore = false): void {
    if (this.isOpen) return;
    const request = ++this.requests;
    this.dispatch({ type: 'open', request, restore });
    this.api.getWorkflow().then(
      (data) => this.dispatch({ type: 'loaded', request, data }),
      (error: unknown) => this.dispatch({ type: 'load-failed', request, error: `could not read the workflow: ${errorText(error)}` }),
    );
  }

  handleKey(e: KeyInput): void {
    const action = boardKeyAction(e);
    if (action === null) return;
    const request = ++this.requests;
    this.dispatch({ type: 'key', action, request });
    const { state } = this;
    if (state.kind !== 'busy' || state.request !== request) return;
    const call =
      state.op === 'apply' ? this.api.applyWorkflow(state.assignment, state.expiry)
      : state.op === 'disable' ? this.api.disableWorkflow()
      : state.op === 'save' ? this.api.saveWorkflowTemplate(state.assignment)
      : this.api.deleteWorkflowTemplate(state.data.templates[state.template].id);
    call.then(
      (result) => this.dispatch({ type: 'done', request, result }),
      (error: unknown) => this.dispatch({ type: 'done', request, result: { ok: false, error: errorText(error) } }),
    );
  }

  private dispatch(event: BoardEvent): void {
    const next = reduce(this.state, event);
    if (next === this.state) return;
    this.state = next;
    this.show(next);
  }
}

// ---- Text ----

export interface BoardLine {
  role: string;
  text: string;
}

const widthOf = (text: string) => [...text].reduce((w, ch) => w + (ch.codePointAt(0)! >= 0x1100 ? 2 : 1), 0);
/** `text` padded with spaces to `cols` columns, a CJK character taking two. */
const pad = (text: string, cols: number) => text + ' '.repeat(Math.max(1, cols - widthOf(text)));
const LABEL_COLS = 14;
const VALUE_COLS = 30;

/** A row: its name, then its value, with ◀ ▶ around the value under the cursor. */
const rowText = (selected: boolean, name: string, value: string) => `${selected ? '▶' : ' '} ${pad(name, LABEL_COLS)}${selected ? '◀ ' : '  '}${pad(value, VALUE_COLS)}${selected ? '▶ ' : '  '}`;

function roleLine(d: Draft, role: WorkflowRole, selected: boolean): BoardLine {
  const option = optionsOf(d, role).find((o) => o.id === d.assignment[role])!;
  const value = `${option.label}${option.available ? '' : BOARD_TEXT.unlisted}`;
  const paused = option.quota.pausedUntilMs === null ? '' : pausedText(option.quota.pausedUntilMs);
  const classes = [selected ? 'selected' : 'row', ...(paused || option.note ? ['paused'] : [])];
  return { role: classes.join(' '), text: `${rowText(selected, ROLE_NAMES[role], value)}${quotaText(option.quota)}${paused}${option.note ?? ''}` };
}

function expiryValue(d: Draft, choice: ExpiryChoice): string {
  if (choice === 'none') return EXPIRY_NAMES.none;
  const atMs = d.data.expiries.find((e) => e.choice === choice)?.atMs ?? null;
  return `${EXPIRY_NAMES[choice]}${atMs === null ? BOARD_TEXT.noReset : `（${shortTime(atMs)}）`}`;
}

/** The title: what is written now, and whether the draft differs. */
function titleText(d: Draft): string {
  const { active } = d.data;
  const written = active === null ? (d.data.rulesOnDisk ? BOARD_TEXT.unrecorded : BOARD_TEXT.never) : `${d.data.templates.find((t) => t.id === active.templateId)?.label ?? BOARD_TEXT.mixed}${expiryNote(active.expiry)}`;
  return `${BOARD_TEXT.title} · 目前：${written}${isDirty(d) ? ` · ${BOARD_TEXT.unsaved}` : ''}`;
}

/** The draft's flow in one line: who analyses, who implements, who reviews. */
function flowText(a: Assignment): string {
  const name = (role: WorkflowRole) => shortName(optionOf(role, a[role])!.runner);
  return `流程：分析 ${name('analysis')} → 實作 主控 → 審查 ${name('review')}／高風險 ${name('risky_review')}`;
}

const ABOUT: BoardLine = { role: 'about', text: BOARD_TEXT.about };

const HINTS: Readonly<Record<'role' | 'template' | 'expiry' | 'off', string>> = { role: BOARD_TEXT.roleHint, template: BOARD_TEXT.templateHint, expiry: BOARD_TEXT.expiryHint, off: BOARD_TEXT.offHint };

function draftLines(state: Extract<BoardState, { kind: 'ready' | 'busy' }>): BoardLine[] {
  const row = rowOf(state);
  const selectedRole = row === 'template' || row === 'expiry' || row === 'off' ? null : row;
  const selectedOption = selectedRole && optionsOf(state, selectedRole).find((o) => o.id === state.assignment[selectedRole]);
  return [
    { role: 'title', text: titleText(state) },
    ABOUT,
    { role: 'info', text: flowText(state.assignment) },
    { role: 'info', text: rowText(false, '主控', BOARD_TEXT.controller(state.data.controllerLabel)).trimEnd() },
    ...WORKFLOW_ROLES.map((role) => roleLine(state, role, role === row)),
    { role: row === 'template' ? 'selected' : 'row', text: rowText(row === 'template', '模板', state.data.templates[state.template]?.label ?? '') },
    { role: row === 'expiry' ? 'selected' : 'row', text: rowText(row === 'expiry', '期限', expiryValue(state, state.expiry)) },
    { role: row === 'off' ? 'selected' : 'row', text: rowText(row === 'off', BOARD_TEXT.off, BOARD_TEXT.offValue) },
    ...(state.data.warning === null ? [] : [{ role: 'warning', text: state.data.warning }]),
    ...(selectedOption?.quota.pausedUntilMs != null ? [{ role: 'warning', text: BOARD_TEXT.pausedWarning }] : []),
    ...(selectedOption?.note ? [{ role: 'warning', text: BOARD_TEXT.noteWarning }] : []),
    ...(state.error === null ? [] : [{ role: 'error', text: state.error }]),
    ...(state.notice === null ? [] : [{ role: 'notice', text: state.notice }]),
    { role: 'hint', text: state.kind === 'busy' ? BOARD_TEXT.busy : HINTS[selectedRole ? 'role' : (row as 'template' | 'expiry' | 'off')] },
  ];
}

/** The window's text, one entry per line. Plain text: the view sets it with `textContent`. */
export function boardLines(state: BoardState): BoardLine[] {
  switch (state.kind) {
    case 'closed':
      return [];
    case 'loading':
      return [{ role: 'title', text: BOARD_TEXT.title }, ABOUT, { role: 'info', text: BOARD_TEXT.loading }];
    case 'failed':
      return [{ role: 'title', text: BOARD_TEXT.title }, ABOUT, { role: 'error', text: BOARD_TEXT.loadFailed }, { role: 'hint', text: BOARD_TEXT.failedHint }];
    case 'ready':
    case 'busy':
      return draftLines(state);
  }
}
