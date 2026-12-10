/**
 * One-click setup (12/9 第 1 點 S1): where the office stands in Claude Code's `~/.claude/settings.json` (its hook and
 * the status line) and in agy's `~/.gemini/config/hooks.json`, and the text each file gets to install or remove the
 * office. Pure: the caller reads the files and writes what comes back.
 *
 * Only the office's own entries are ever touched: a hook that runs `Pixel Office.exe --hook` (any install folder), the
 * status line command `statuslineCommand` writes, and agy's `pixel-office` block. Everything else, key order included,
 * is written back as it was read.
 */
import { win32 } from 'node:path';
import { AGY_HOOK_EVENTS, AGY_HOOK_NAME, HOOK_EVENTS, HOOK_TIMEOUT_SEC, agyCommandLine, agyHookSnippet, type CommandHook } from './hook-snippet.ts';
import { isOfficeExe, parseStatuslineCommand, statuslineCommand, type StatuslineShell, type StatuslineTarget } from './statusline.ts';

export const SETUP_ITEMS = ['hooks', 'statusline', 'agy'] as const;
export type SetupItemId = (typeof SETUP_ITEMS)[number];

/**
 * - `not-installed`: no `~/.claude` (Claude Code never ran) or no `~/.gemini` (no agy); nothing to set up.
 * - `unreadable`: the file is not JSON, or the part the office would change has a shape it does not know; never written.
 * - `unsupported`: the install path cannot be written into this setting (`reason` says which characters).
 * - hooks: `missing` (none of the office's), `partial` (some events), `installed`, `stale` (an old install folder).
 * - statusline: `none` (no status line, or an empty command), `ours`, `wrapped` (the office's around the user's),
 *   `stale` (another install folder or shell), `other` (the user's, and no quota reaches the office),
 *   `other-has-quota` (the user's, which records the quota now or once did).
 * - agy: `missing`, `installed`, `stale` (a hook command runs another path), `disabled` (the block has
 *   `"enabled": false`: an install only moves its commands, and it stays off).
 */
export type SetupStatus = 'not-installed' | 'unreadable' | 'unsupported' | 'missing' | 'partial' | 'installed' | 'stale' | 'none' | 'ours' | 'wrapped' | 'other' | 'other-has-quota' | 'disabled';

export interface SetupItem {
  id: SetupItemId;
  status: SetupStatus;
  /** Why it is `unreadable` or `unsupported`; else null. */
  reason: string | null;
  /** An install would change it. */
  installable: boolean;
  /** It holds the office's settings, which a remove takes out. */
  removable: boolean;
  /** Checked when the window opens, and a reason for the window to open by itself. */
  suggested: boolean;
  /** `partial`: the events still missing; else empty. */
  missingEvents: string[];
}

/** A file's text as read: null when there is no such file, `{ error }` (its code) when it is there but cannot be read. */
export type FileText = string | null | { error: string };

/** The files as read. */
export interface SetupFiles {
  claudeSettings: FileText;
  /** `~/.claude` exists. */
  claudeDir: boolean;
  agyHooks: FileText;
  /** `~/.gemini` exists. */
  agyDir: boolean;
  /** Another status line records the quota: `statusline-state.json` was written in the last day, now or once (`setup.json`). */
  quotaSeen: boolean;
}

export interface SetupInput extends SetupFiles {
  /** The installed exe and the status line it runs. */
  target: StatuslineTarget;
}

/** The new text of each file that changes; a file left out stays as it is. */
export interface SetupWrites {
  claudeSettings?: string;
  agyHooks?: string;
}

export type SetupFileId = keyof SetupWrites;

/** What the setup window shows (main's answer). */
export interface SetupData {
  /** False in a source checkout run in default mode: it would point the real settings at the checkout. */
  available: boolean;
  items: SetupItem[];
  /** The shell Claude Code will run the status line in, which the status line is written for; null when not offered. */
  shell: StatuslineShell | null;
  /** Open by itself (`promptsSetup`). */
  prompt: boolean;
  /** Each file as the user knows it: `~/.claude/settings.json`. */
  files: Record<SetupFileId, string>;
}

/** What a write did. */
export interface SetupResult {
  data: SetupData;
  /** The items whose state the write changed. */
  changed: SetupItemId[];
  /** The backups made, shown as `~/…`. */
  backups: string[];
  /** What failed, one line each; nothing else is lost. */
  errors: string[];
}

const INSTALLABLE: ReadonlySet<SetupStatus> = new Set(['missing', 'partial', 'stale', 'none', 'other', 'other-has-quota', 'disabled']);
const SUGGESTED: ReadonlySet<SetupStatus> = new Set(['missing', 'partial', 'stale', 'none', 'other']);

/** Why an install path cannot be written, by where it would go. */
const UNSUPPORTED: Readonly<Record<StatuslineShell | 'agy', string>> = {
  bash: '安裝資料夾的路徑有 " $ ` \\ 這類字元，Git Bash 的狀態列寫不進去',
  powershell: "安裝資料夾的路徑有 ' 或彎引號，PowerShell 的狀態列寫不進去",
  agy: '安裝資料夾的路徑有 " 或 %，agy 的指令列寫不進去',
};

// ---- JSON files, written back in their own style ----

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

interface JsonFile {
  value: Json;
  /** How the file was written: its indent (`''` for one line), line ending, final newline and byte order mark, kept on the way back. */
  indent: string;
  eol: '\n' | '\r\n';
  finalEol: boolean;
  bom: boolean;
}

type Parsed = { ok: true; file: JsonFile } | { ok: false; reason: string };

/** A missing file is an empty object; a file that cannot be read, or is not a JSON object, is refused. */
function parseJsonFile(text: FileText): Parsed {
  if (text === null) return { ok: true, file: { value: {}, indent: '  ', eol: '\n', finalEol: true, bom: false } };
  if (typeof text === 'object') return { ok: false, reason: `讀取失敗 ${text.error}` };
  const bom = text.startsWith('﻿');
  const body = bom ? text.slice(1) : text;
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return { ok: false, reason: '不是合法的 JSON' };
  }
  if (!isObject(value)) return { ok: false, reason: '最外層不是物件' };
  // A one-line object with keys was written compact on purpose; an empty one says nothing, so it gets two spaces.
  const oneLine = !body.trim().includes('\n') && Object.keys(value).length > 0;
  const indent = oneLine ? '' : (/\n([ \t]+)\S/.exec(body)?.[1] ?? '  ');
  return { ok: true, file: { value, indent, eol: body.includes('\r\n') ? '\r\n' : '\n', finalEol: /\n\s*$/.test(body) || body.trim() === '', bom } };
}

function formatJsonFile({ value, indent, eol, finalEol, bom }: JsonFile): string {
  return `${bom ? '﻿' : ''}${JSON.stringify(value, null, indent).replaceAll('\n', eol)}${finalEol ? eol : ''}`;
}

// ---- Claude Code hooks ----

/** The office's hook as `hookSnippet` writes it, for `exe`. */
const officeHook = (exe: string): CommandHook => ({ type: 'command', command: exe, args: ['--hook'], async: true, timeout: HOOK_TIMEOUT_SEC });

/** Any install's hook: `<…>\Pixel Office.exe` with `--hook` only. A source checkout's `node … pixel-hook.js` is not. */
const isOfficeHook = (h: unknown): h is Json =>
  isObject(h) && h.type === 'command' && typeof h.command === 'string' && isOfficeExe(h.command) && Array.isArray(h.args) && h.args.length === 1 && h.args[0] === '--hook';

/** Windows paths: either slash, any case. */
const samePath = (a: string, b: string) => win32.normalize(a).toLowerCase() === win32.normalize(b).toLowerCase();

/** `hooks` as Claude Code reads it, or why the office will not touch it. */
function hooksOf(settings: Json): { ok: true; hooks: Json | undefined } | { ok: false; reason: string } {
  const { hooks } = settings;
  if (hooks === undefined) return { ok: true, hooks: undefined };
  if (!isObject(hooks)) return { ok: false, reason: '"hooks" 不是物件' };
  const bad = HOOK_EVENTS.find((e) => hooks[e] !== undefined && !Array.isArray(hooks[e]));
  return bad === undefined ? { ok: true, hooks } : { ok: false, reason: `"hooks.${bad}" 不是陣列` };
}

/** Every office hook in `hooks`, by event, with whether it runs `exe`. Groups and events of other shapes are skipped. */
function officeHooksIn(hooks: Json | undefined, exe: string): { event: string; current: boolean }[] {
  const found: { event: string; current: boolean }[] = [];
  for (const [event, groups] of Object.entries(hooks ?? {})) {
    if (!Array.isArray(groups)) continue;
    for (const group of groups) {
      if (!isObject(group) || !Array.isArray(group.hooks)) continue;
      for (const h of group.hooks) if (isOfficeHook(h)) found.push({ event, current: samePath(h.command as string, exe) });
    }
  }
  return found;
}

function hooksItem(settings: Json, exe: string): ItemState {
  const read = hooksOf(settings);
  if (!read.ok) return { status: 'unreadable', reason: read.reason };
  const found = officeHooksIn(read.hooks, exe);
  if (found.length === 0) return { status: 'missing' };
  if (found.some((f) => !f.current)) return { status: 'stale', removable: true };
  const missing = HOOK_EVENTS.filter((e) => !found.some((f) => f.event === e));
  return missing.length === 0 ? { status: 'installed', removable: true } : { status: 'partial', removable: true, missingEvents: missing };
}

/**
 * Takes out every office hook `drop` picks, then every group and event that held nothing else, and `hooks` itself
 * when the office's were all it held. What was already empty stays.
 */
function pruneHooks(settings: Json, drop: (event: string, hook: Json) => boolean): void {
  const hooks = settings.hooks as Json | undefined;
  if (hooks === undefined) return;
  const before = Object.keys(hooks).length;
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups) || groups.length === 0) continue;
    const kept = groups.filter((group) => {
      if (!isObject(group) || !Array.isArray(group.hooks) || group.hooks.length === 0) return true;
      group.hooks = group.hooks.filter((h) => !(isOfficeHook(h) && drop(event, h)));
      return (group.hooks as unknown[]).length > 0;
    });
    if (kept.length === 0) delete hooks[event];
    else hooks[event] = kept;
  }
  if (before > 0 && Object.keys(hooks).length === 0) delete settings.hooks;
}

/**
 * Every office event runs `exe` once more: an old install's hook moves to `exe` where the event has none yet and goes
 * where it has, and an event with none gets its own group at the end. Other hooks are never touched.
 */
function installHooks(settings: Json, exe: string): void {
  const hooks = (settings.hooks ?? {}) as Json;
  settings.hooks = hooks;
  const covered = new Set(officeHooksIn(hooks, exe).filter((f) => f.current).map((f) => f.event));
  pruneHooks(settings, (event, h) => {
    if (samePath(h.command as string, exe)) return false;
    if ((HOOK_EVENTS as readonly string[]).includes(event) && !covered.has(event)) {
      h.command = exe;
      covered.add(event);
      return false;
    }
    return true;
  });
  settings.hooks = hooks;
  for (const event of HOOK_EVENTS) {
    if (covered.has(event)) continue;
    hooks[event] = [...((hooks[event] as unknown[] | undefined) ?? []), { hooks: [officeHook(exe)] }];
  }
}

// ---- Claude Code status line ----

/** `line` is the `statusLine` object whose command is empty, kept (with `padding` and the rest) when the office fills it. */
type StatusLineRead =
  | { kind: 'none'; line: Json | null }
  | { kind: 'unreadable'; reason: string }
  | { kind: 'other'; line: Json }
  | { kind: 'office'; line: Json; wrapped: string | null; current: boolean };

/** This install's command for `wrapped`, or null when its path cannot be written for `target.shell`. */
function commandFor(target: StatuslineTarget, wrapped: string | null): string | null {
  try {
    return statuslineCommand(target, wrapped);
  } catch {
    return null;
  }
}

function statusLineOf(settings: Json, target: StatuslineTarget): StatusLineRead {
  const line = settings.statusLine;
  if (line === undefined) return { kind: 'none', line: null };
  if (!isObject(line) || typeof line.command !== 'string') return { kind: 'unreadable', reason: '"statusLine" 沒有 command 指令' };
  // An empty command shows nothing: there is no status line to wrap.
  if (line.command.trim() === '') return { kind: 'none', line };
  const office = parseStatuslineCommand(line.command);
  if (office === null) return { kind: 'other', line };
  return { kind: 'office', line, wrapped: office.wrapped, current: line.command === commandFor(target, office.wrapped) };
}

/**
 * Removable whenever the file holds the office's command, any folder or shell: a remove needs no install path. Only
 * an install needs this install's path to be writable.
 */
function statuslineItem(settings: Json, target: StatuslineTarget, quotaSeen: boolean): ItemState {
  const read = statusLineOf(settings, target);
  if (read.kind === 'unreadable') return { status: 'unreadable', reason: read.reason };
  const removable = read.kind === 'office';
  if (commandFor(target, null) === null) return { status: 'unsupported', reason: UNSUPPORTED[target.shell], removable };
  switch (read.kind) {
    case 'none':
      return { status: 'none' };
    case 'other':
      return { status: quotaSeen ? 'other-has-quota' : 'other' };
    case 'office':
      return { status: !read.current ? 'stale' : read.wrapped === null ? 'ours' : 'wrapped', removable };
  }
}

/** The office's status line: its own where none was, around the user's, or moved to this install. Other fields stay. */
function installStatusLine(settings: Json, target: StatuslineTarget): void {
  const read = statusLineOf(settings, target);
  if (read.kind === 'none') {
    const line = { type: 'command', command: statuslineCommand(target, null) };
    if (read.line === null) settings.statusLine = line;
    else Object.assign(read.line, line);
  } else if (read.kind === 'other') read.line.command = statuslineCommand(target, read.line.command as string);
  else if (read.kind === 'office' && !read.current) read.line.command = statuslineCommand(target, read.wrapped);
}

/** No office status line: the user's own back as it was, or none. */
function removeStatusLine(settings: Json, target: StatuslineTarget): void {
  const read = statusLineOf(settings, target);
  if (read.kind !== 'office') return;
  if (read.wrapped === null) delete settings.statusLine;
  else read.line.command = read.wrapped;
}

// ---- agy ----

/** What this install writes into agy's `pixel-office` block: one command line, and the whole block for a new one. */
function agyTarget(exe: string): { ok: true; command: string; block: Json } | { ok: false } {
  try {
    const command = agyCommandLine(exe, ['--hook']);
    return { ok: true, command, block: agyHookSnippet(command)[AGY_HOOK_NAME] };
  } catch {
    return { ok: false };
  }
}

/** The hooks under one event of a block: each entry that has a `command`, and each in a matcher group's `hooks`. */
function agyHooksOf(entries: unknown): Json[] {
  if (!Array.isArray(entries)) return [];
  return entries.flatMap((e): Json[] => {
    if (!isObject(e)) return [];
    if (typeof e.command === 'string') return [e];
    return Array.isArray(e.hooks) ? e.hooks.filter((h): h is Json => isObject(h) && typeof h.command === 'string') : [];
  });
}

/** Current: every office event runs `command`, and nothing in them runs another. Other keys (`enabled`) do not count. */
const agyCurrent = (block: unknown, command: string): boolean =>
  isObject(block) &&
  AGY_HOOK_EVENTS.every((event) => {
    const hooks = agyHooksOf(block[event]);
    return hooks.length > 0 && hooks.every((h) => h.command === command);
  });

/**
 * The block runs `command`: each hook command in it changes in place, so `enabled`, a timeout or a matcher the user
 * set stays; an office event with no hook gets this install's entry. A block that is not an object is replaced.
 */
function installAgy(hooks: Json, target: { command: string; block: Json }): void {
  const block = hooks[AGY_HOOK_NAME];
  if (!isObject(block)) {
    hooks[AGY_HOOK_NAME] = target.block;
    return;
  }
  for (const event of AGY_HOOK_EVENTS) {
    const found = agyHooksOf(block[event]);
    if (found.length === 0) block[event] = target.block[event];
    for (const h of found) h.command = target.command;
  }
}

/** Removable whenever the block is there, whatever this install's path: a remove needs none. */
function agyItem(input: SetupInput, parsed: Parsed): ItemState {
  if (!input.agyDir) return { status: 'not-installed' };
  if (!parsed.ok) return { status: 'unreadable', reason: parsed.reason };
  const now = parsed.file.value[AGY_HOOK_NAME];
  const removable = now !== undefined;
  if (isObject(now) && now.enabled === false) return { status: 'disabled', removable };
  const target = agyTarget(input.target.exe);
  if (!target.ok) return { status: 'unsupported', reason: UNSUPPORTED.agy, removable };
  if (now === undefined) return { status: 'missing' };
  return { status: agyCurrent(now, target.command) ? 'installed' : 'stale', removable };
}

// ---- The three items ----

/** One item's state as each file's reader sees it; the rest of `SetupItem` follows from the status. */
interface ItemState {
  status: SetupStatus;
  reason?: string;
  removable?: boolean;
  missingEvents?: string[];
}

const item = (id: SetupItemId, { status, reason, removable = false, missingEvents = [] }: ItemState): SetupItem => ({
  id,
  status,
  reason: reason ?? null,
  installable: INSTALLABLE.has(status),
  removable,
  suggested: SUGGESTED.has(status),
  missingEvents,
});

/** Where the office stands in each file. */
export function inspectSetup(input: SetupInput): SetupItem[] {
  const claude = parseJsonFile(input.claudeSettings);
  const agy = item('agy', agyItem(input, parseJsonFile(input.agyHooks)));
  if (!input.claudeDir) return [item('hooks', { status: 'not-installed' }), item('statusline', { status: 'not-installed' }), agy];
  if (!claude.ok) return [item('hooks', { status: 'unreadable', reason: claude.reason }), item('statusline', { status: 'unreadable', reason: claude.reason }), agy];
  return [item('hooks', hooksItem(claude.file.value, input.target.exe)), item('statusline', statuslineItem(claude.file.value, input.target, input.quotaSeen)), agy];
}

/** `env.CLAUDE_CODE_GIT_BASH_PATH` in Claude Code's settings, which Claude Code applies before it looks for Git Bash. */
export function settingsGitBashPath(text: FileText): string | undefined {
  const parsed = parseJsonFile(text);
  const env = parsed.ok ? parsed.file.value.env : undefined;
  const path = isObject(env) ? env.CLAUDE_CODE_GIT_BASH_PATH : undefined;
  return typeof path === 'string' && path.trim() !== '' ? path : undefined;
}

/** The text that `change` makes of one file, or nothing when it stays the same. */
function rewrite(text: FileText, change: (value: Json) => void): string | undefined {
  const parsed = parseJsonFile(text);
  if (!parsed.ok) return undefined;
  const before = JSON.stringify(parsed.file.value);
  change(parsed.file.value);
  if (JSON.stringify(parsed.file.value) === before) return undefined;
  return formatJsonFile(parsed.file);
}

/** Each item in `ids` that an install would change, installed; the rest, and every other key, as they were. */
export function planInstall(input: SetupInput, ids: readonly SetupItemId[]): SetupWrites {
  const items = inspectSetup(input);
  const go = (id: SetupItemId) => ids.includes(id) && items.find((i) => i.id === id)!.installable;
  const writes: SetupWrites = {};
  if (go('hooks') || go('statusline')) {
    const text = rewrite(input.claudeSettings, (settings) => {
      if (go('hooks')) installHooks(settings, input.target.exe);
      if (go('statusline')) installStatusLine(settings, input.target);
    });
    if (text !== undefined) writes.claudeSettings = text;
  }
  const agy = agyTarget(input.target.exe);
  if (go('agy') && agy.ok) {
    const text = rewrite(input.agyHooks, (hooks) => installAgy(hooks, agy));
    if (text !== undefined) writes.agyHooks = text;
  }
  return writes;
}

/** The office taken out of every file that holds it: its hooks, its status line (the user's back), its agy block. */
export function planRemove(input: SetupInput): SetupWrites {
  const items = inspectSetup(input);
  const has = (id: SetupItemId) => items.find((i) => i.id === id)!.removable;
  const writes: SetupWrites = {};
  if (input.claudeSettings !== null && (has('hooks') || has('statusline'))) {
    const text = rewrite(input.claudeSettings, (settings) => {
      if (has('hooks')) pruneHooks(settings, () => true);
      if (has('statusline')) removeStatusLine(settings, input.target);
    });
    if (text !== undefined) writes.claudeSettings = text;
  }
  if (input.agyHooks !== null && has('agy')) {
    const text = rewrite(input.agyHooks, (hooks) => void delete hooks[AGY_HOOK_NAME]);
    if (text !== undefined) writes.agyHooks = text;
  }
  return writes;
}

/**
 * The items' state in one string: the window opens by itself again only once it changes (`setup.json`). Whether
 * another status line records the quota is one class, so a quota file going stale and fresh again never reopens it.
 */
export const setupSignature = (items: readonly SetupItem[]): string => items.map((i) => `${i.id}:${i.status === 'other-has-quota' ? 'other' : i.status}`).join(',');

/**
 * The window opens by itself: a hook missing or stale, no status line, or the office's own gone stale, and the user
 * has not closed it on this same state. Another status line alone never opens it: it is the user's, and wrapping it
 * is a suggestion only.
 */
export const promptsSetup = (items: readonly SetupItem[], dismissed: string | null): boolean => items.some((i) => i.suggested && i.status !== 'other') && setupSignature(items) !== dismissed;
