/**
 * The subagent list (12/9 第 3 點): every live subagent, drawn or not, opened from 「+N」 at the doors once more of them
 * run than the guest seats and waiting tiles hold. Like the log it never takes focus or the mouse; the scene feeds it
 * every key while it is open. The rows come from the world, so the list follows the office while it shows.
 */
import type { CreatureSnapshot, Look, SubagentListDump } from '../shared/types.ts';
import type { World } from '../shared/world.ts';
import { hasModifier, isConfirm, type KeyInput } from './model-switch-menu.ts';
import { logKeyAction, type LogLine } from './find-me-log-view.ts';
import { STATE_LABEL, formatDuration } from './visuals.ts';

/** Rows shown at once; the arrows scroll the rest into view. */
export const SUBAGENT_ROWS = 8;

/** With the window closed: Enter or Space beside a door while 「+N」 shows, standing still. */
export const opensSubagentList = (e: KeyInput, byDoor: boolean): boolean => byDoor && !e.repeat && !hasModifier(e) && isConfirm(e);

/** Every live subagent, in arrival order: the ones drawn, then the ones waiting offstage. One walking out is gone. */
export const liveSubagents = (world: Pick<World, 'creatures' | 'offstage'>): CreatureSnapshot[] => [
  ...world.creatures.filter((c) => c.subagent !== null && c.leaving === null),
  ...world.offstage.map((o) => o.snapshot),
];

/** One subagent's row: name, model, type, what it does, project, how long it has run. Plain text. */
export function subagentRow(c: CreatureSnapshot, nowMs: number, nameOf: (look: Look) => string): string {
  const elapsed = c.startedAtEpochMs === null ? null : `已跑 ${formatDuration((nowMs - c.startedAtEpochMs) / 1000)}`;
  const parts = [nameOf(c.look), c.subagent?.actualModel ?? 'model pending', c.subagent?.agentType ?? 'subagent', c.task ?? STATE_LABEL[c.state], c.project, elapsed];
  return parts.filter((part) => part !== null).join(' · ');
}

/** The window's text: at most `SUBAGENT_ROWS` rows around the selected one. */
export function subagentListLines(rows: readonly string[], index: number): LogLine[] {
  const title: LogLine = { role: 'title', text: `子代理清單（${rows.length}）` };
  const about: LogLine = { role: 'about', text: '正在跑的子代理，包括客座和等候位坐不下、沒畫出來的' };
  if (rows.length === 0) return [title, about, { role: 'info', text: '現在沒有子代理' }, { role: 'hint', text: 'Esc 關閉' }];
  const top = Math.max(0, Math.min(index - Math.floor(SUBAGENT_ROWS / 2), rows.length - SUBAGENT_ROWS));
  const shown = rows.slice(top, top + SUBAGENT_ROWS).map((text, i): LogLine => {
    const selected = top + i === index;
    return { role: selected ? 'selected' : 'row', text: `${selected ? '▶' : ' '} ${text}` };
  });
  return [title, about, ...shown, { role: 'hint', text: '↑↓ 捲動 · Esc 關閉' }];
}

/** Runs the list window; `show` gets its lines whenever they change. */
export class SubagentList {
  private readonly world: Pick<World, 'creatures' | 'offstage'>;
  private readonly nameOf: (look: Look) => string;
  private readonly show: (lines: LogLine[]) => void;
  /** The selected row; null while closed. */
  private index: number | null = null;
  private count = 0;
  private shown = '';

  constructor(world: Pick<World, 'creatures' | 'offstage'>, nameOf: (look: Look) => string, show: (lines: LogLine[]) => void) {
    this.world = world;
    this.nameOf = nameOf;
    this.show = show;
  }

  get isOpen(): boolean {
    return this.index !== null;
  }

  /** What `state()` reports: null while closed. */
  dump(): SubagentListDump | null {
    return this.index === null ? null : { count: this.count, selectedIndex: this.index };
  }

  open(): void {
    if (this.isOpen) return;
    this.index = 0;
    this.refresh(Date.now());
  }

  handleKey(e: KeyInput): void {
    const action = logKeyAction(e);
    if (action === null || this.index === null) return;
    if (action === 'close') {
      this.index = null;
      this.shown = '';
      this.show([]);
      return;
    }
    this.index += action === 'down' ? 1 : -1;
    this.refresh(Date.now());
  }

  /** Lists the office as it is now; cheap when nothing changed, so the scene calls it every frame while open. */
  refresh(nowMs: number): void {
    if (this.index === null) return;
    const rows = liveSubagents(this.world).map((c) => subagentRow(c, nowMs, this.nameOf));
    this.count = rows.length;
    this.index = Math.min(Math.max(0, this.index), Math.max(0, rows.length - 1));
    const lines = subagentListLines(rows, this.index);
    const key = JSON.stringify(lines);
    if (key === this.shown) return;
    this.shown = key;
    this.show(lines);
  }
}
