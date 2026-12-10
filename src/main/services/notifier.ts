/**
 * AI 找我 in the main process (M3 D3): each call the office raises is logged once, toasted when it is Tier 1, and
 * pushed to the renderer. No Electron import: the toast and the push are injected, so tests run on a temp dir.
 */
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { formatFindMeLine, listFindMeLog, trimFindMeLog } from '../../shared/find-me-log.ts';
import { writeTextAtomic } from '../../shared/launcher.ts';
import { spriteKey } from '../../shared/looks.ts';
import { opensModelMenu } from '../../shared/model-switch.ts';
import { opensWorkflowBoard } from '../../shared/workflow.ts';
import type { FindMeEntry, FindMeEvent, RoomCall } from '../../shared/types.ts';

export interface NotifierDeps {
  /** `find-me.jsonl`. */
  logPath: string;
  /** Folded to `~` in summaries and project names. */
  homeDir: string;
  /** Isolated mode (tests, verify runs) never shows a real toast. */
  isolated: boolean;
  showToast(event: FindMeEvent): void;
  send(event: FindMeEvent): void;
  onError(error: unknown): void;
  /** How many call ids it remembers to drop a repeat. */
  rememberIds?: number;
}

export interface Notifier {
  /** Never throws: a failed write or toast goes to `onError`, and the call still reaches the renderer. */
  notify(calls: readonly RoomCall[]): void;
  /** The log, newest first, at most 100. */
  list(): FindMeEntry[];
}

export function createNotifier({ logPath, homeDir, isolated, showToast, send, onError, rememberIds = 500 }: NotifierDeps): Notifier {
  const seen = new Set<string>();
  const firstTime = (id: string) => {
    if (seen.has(id)) return false;
    seen.add(id);
    if (seen.size > rememberIds) seen.delete(seen.values().next().value!);
    return true;
  };

  function append(line: string): void {
    mkdirSync(dirname(logPath), { recursive: true });
    appendFileSync(logPath, `${line}\n`);
    const trimmed = trimFindMeLog(readFileSync(logPath, 'utf8'));
    if (trimmed !== null) writeTextAtomic(logPath, trimmed);
  }

  /** Runs one side effect; its failure is reported and the call goes on. */
  const attempt = (effect: () => void) => {
    try {
      effect();
    } catch (error) {
      onError(error);
    }
  };

  return {
    notify(calls) {
      for (const call of calls) {
        if (!firstTime(call.id)) continue;
        const line = formatFindMeLine(call, homeDir);
        const event: FindMeEvent = { ...(JSON.parse(line) as FindMeEntry), room: call.room, toast: call.tier === 1 };
        attempt(() => append(line));
        if (event.toast && !isolated) attempt(() => showToast(event));
        attempt(() => send(event));
      }
    },
    list() {
      let text: string;
      try {
        text = readFileSync(logPath, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') onError(error);
        return [];
      }
      return listFindMeLog(text, homeDir);
    },
  };
}

/**
 * A Tier 1 toast's text (D6): the room's project in the title, as the window's title names it (12/10 第 11 點), then
 * the creature's name as the inspect card shows it (by its look) and the summary.
 */
export const findMeToast = (entry: FindMeEntry, names: ReadonlyMap<string, string>): { title: string; body: string } => ({
  title: entry.project === null ? 'Pixel Office' : `Pixel Office: ${entry.project}`,
  body: `${names.get(spriteKey(entry.look)) ?? entry.look}：${entry.summary}`,
});

export interface FrontableWindow {
  isDestroyed(): boolean;
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  setAlwaysOnTop(flag: boolean): void;
  focus(): void;
  moveTop(): void;
}

/**
 * Brings `win` to the front on Windows, where `focus()` from a background process only flashes the taskbar:
 * restore if minimized, show, briefly pin always-on-top, focus and moveTop, then release always-on-top.
 */
export function bringToFront(win: FrontableWindow | null | undefined): void {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.setAlwaysOnTop(true);
  win.focus();
  win.moveTop();
  win.setAlwaysOnTop(false);
}

/** The channel main sends on a toast click that should open the model switch menu (M5). */
export const OPEN_MODEL_MENU = 'office:open-model-menu';
/** The channel main sends on a toast click that should open the workflow board, its workflow ran out (M8 D6). */
export const OPEN_WORKFLOW_BOARD = 'office:open-workflow-board';
/** The channel main sends, with the room's id, on a toast click for a call from another room (12/10 第 11 點). */
export const OPEN_ROOM = 'office:open-room';

export interface ToastTarget extends FrontableWindow {
  webContents: { isDestroyed(): boolean; send(channel: string, ...args: unknown[]): void };
}

/**
 * A toast click: brings the office forward; for a call from a room other than `currentRoom` (an id) asks it to switch
 * there, where the creature then walks over; for Opus running out to open the model switch menu, and for a workflow
 * that ran out, the workflow board.
 */
export function onToastClick(event: Pick<FindMeEvent, 'reason' | 'room'>, win: ToastTarget | null | undefined, currentRoom: number | null): void {
  if (!win || win.isDestroyed()) return;
  bringToFront(win);
  if (win.webContents.isDestroyed()) return;
  if (event.room !== null && event.room !== currentRoom) win.webContents.send(OPEN_ROOM, event.room);
  else if (opensModelMenu(event)) win.webContents.send(OPEN_MODEL_MENU);
  else if (opensWorkflowBoard(event)) win.webContents.send(OPEN_WORKFLOW_BOARD);
}
