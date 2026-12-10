import { describe, expect, it } from 'vitest';
import type { SetupData, SetupItem, SetupItemId, SetupResult, SetupStatus } from '../shared/setup.ts';
import { dismiss } from './click-outside.ts';
import type { KeyInput } from './model-switch-menu.ts';
import { SETUP_TEXT, SetupWindow, itemText, setupKeyAction, setupLines, type SetupApi, type SetupState } from './setup-window.ts';

const key = (k: string, extra: Partial<KeyInput> = {}): KeyInput => ({ key: k, code: '', repeat: false, ctrlKey: false, altKey: false, metaKey: false, ...extra });
const FILES = { claudeSettings: '~/.claude/settings.json', agyHooks: '~/.gemini/config/hooks.json', codexHooks: '~/.codex/hooks.json' };

const INSTALLABLE = new Set<SetupStatus>(['missing', 'partial', 'stale', 'none', 'other', 'other-has-quota', 'disabled']);
const REMOVABLE = new Set<SetupStatus>(['partial', 'installed', 'stale', 'ours', 'wrapped', 'disabled']);
const SUGGESTED = new Set<SetupStatus>(['missing', 'partial', 'stale', 'none', 'other']);
const REASONS: Partial<Record<SetupStatus, string>> = { unreadable: '不是合法的 JSON', unsupported: '安裝資料夾的路徑有 " 或 %，agy 的指令列寫不進去' };
const item = (id: SetupItemId, status: SetupStatus): SetupItem => ({ id, status, reason: REASONS[status] ?? null, installable: INSTALLABLE.has(status), removable: REMOVABLE.has(status), suggested: SUGGESTED.has(status), missingEvents: status === 'partial' ? ['Stop', 'Notification'] : [] });
const data = (hooks: SetupStatus, statusline: SetupStatus, agy: SetupStatus, over: Partial<SetupData> = {}): SetupData => ({ available: true, items: [item('hooks', hooks), item('statusline', statusline), item('agy', agy)], shell: 'bash', prompt: true, files: FILES, ...over });
const NEW_PC = data('missing', 'none', 'missing');
const DONE = data('installed', 'ours', 'installed', { prompt: false });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}
const flush = () => new Promise<void>((done) => setTimeout(done, 0));

function setup() {
  const gets: ReturnType<typeof deferred<SetupData>>[] = [];
  const sent: { op: 'install' | 'remove'; ids?: SetupItemId[]; reply: ReturnType<typeof deferred<SetupResult>> }[] = [];
  let dismissed = 0;
  const api: SetupApi = {
    getSetup: () => {
      const d = deferred<SetupData>();
      gets.push(d);
      return d.promise;
    },
    installSetup: (ids) => {
      const reply = deferred<SetupResult>();
      sent.push({ op: 'install', ids, reply });
      return reply.promise;
    },
    removeSetup: () => {
      const reply = deferred<SetupResult>();
      sent.push({ op: 'remove', reply });
      return reply.promise;
    },
    dismissSetup: async () => void dismissed++,
  };
  const shown: SetupState[] = [];
  const win = new SetupWindow(api, (state) => shown.push(state));
  const press = (k: string, extra?: Partial<KeyInput>) => win.handleKey(key(k, extra));
  const text = () => setupLines(shown.at(-1) ?? { kind: 'closed' }).map((l) => l.text);
  return { win, gets, sent, press, text, dump: () => win.dump(), dismissed: () => dismissed };
}

async function opened(d = NEW_PC) {
  const t = setup();
  t.win.open();
  t.gets[0].resolve(d);
  await flush();
  return t;
}
const times = (t: ReturnType<typeof setup>, k: string, n: number) => {
  for (let i = 0; i < n; i++) t.press(k);
};

describe('setupKeyAction', () => {
  it('arrows move even held, Space checks, Enter acts, Escape closes; modifiers and repeats of the rest do nothing', () => {
    expect(setupKeyAction(key('ArrowDown', { repeat: true }))).toBe('down');
    expect(setupKeyAction(key(' '))).toBe('toggle');
    expect(setupKeyAction(key('Process', { code: 'Space' }))).toBe('toggle');
    expect(setupKeyAction(key('Process', { code: 'NumpadEnter' }))).toBe('confirm');
    expect(setupKeyAction(key('Escape'))).toBe('close');
    expect(setupKeyAction(key('Enter', { repeat: true }))).toBeNull();
    expect(setupKeyAction(key('ArrowUp', { ctrlKey: true }))).toBeNull();
    expect(setupKeyAction(key('ArrowLeft'))).toBeNull();
  });
});

describe('SetupWindow', () => {
  it('opens on a fresh read, with what needs doing checked and the cursor on the first item', async () => {
    const t = await opened();
    expect(t.dump()).toEqual({
      step: 'items',
      available: true,
      row: 'hooks',
      items: [
        { id: 'hooks', status: 'missing', checked: true, installable: true, removable: false },
        { id: 'statusline', status: 'none', checked: true, installable: true, removable: false },
        { id: 'agy', status: 'missing', checked: true, installable: true, removable: false },
      ],
      op: null,
      files: [],
      changed: [],
      backups: [],
      errors: [],
      error: null,
    });
    expect(t.text()).toEqual([
      '模型 hook 設定',
      SETUP_TEXT.about,
      '▶ [x] Claude Code hook：未設定 → 加入 9 個事件到 ~/.claude/settings.json',
      '  [x] Claude Code 狀態列：沒有狀態列 → 裝辦公室的（顯示模型和額度，並記錄 Opus 額度）',
      '  [x] agy hook：未設定 → 加入 pixel-office 區塊到 ~/.gemini/config/hooks.json',
      '  寫入勾選的項目',
      '  全部拿掉',
      '  以後再說',
      '↑↓ 選擇 · 空白鍵 勾選 · Enter 執行 · Esc 關閉',
    ]);
  });

  it('asks twice: Enter lists the files, a second Enter writes only the checked items', async () => {
    const t = await opened();
    t.press('ArrowDown');
    t.press(' ');
    expect(t.dump()!.items.map((i) => i.checked)).toEqual([true, false, true]);
    t.press('Enter');
    expect(t.sent).toEqual([]);
    expect(t.dump()).toMatchObject({ step: 'confirm', op: 'install', files: ['~/.claude/settings.json（Claude Code hook）', '~/.gemini/config/hooks.json（agy hook）'] });
    expect(t.text().slice(2)).toEqual(['要寫入這些檔案（會先備份）：', '  ・~/.claude/settings.json（Claude Code hook）', '  ・~/.gemini/config/hooks.json（agy hook）', 'Enter 確定寫入 · Esc 返回']);
    t.press('Enter');
    expect(t.sent.map((s) => [s.op, s.ids])).toEqual([['install', ['hooks', 'agy']]]);
    expect(t.dump()).toMatchObject({ step: 'busy' });
    times(t, 'Escape', 2);
    expect(t.dump()).toMatchObject({ step: 'busy' });
    t.sent[0].reply.resolve({ data: data('installed', 'none', 'installed'), changed: ['hooks', 'agy'], backups: ['~/.claude/settings.json.pixel-office-backup-20261210-093005'], errors: [] });
    await flush();
    expect(t.dump()).toMatchObject({ step: 'items', row: 'statusline', changed: ['hooks', 'agy'], backups: ['~/.claude/settings.json.pixel-office-backup-20261210-093005'] });
    expect(t.text().slice(-4)).toEqual(['已寫入：Claude Code hook、agy hook', '備份：~/.claude/settings.json.pixel-office-backup-20261210-093005', '重新開 Claude Code／agy／Codex 之後生效', SETUP_TEXT.hint]);
    // After the write, what still needs doing is checked again.
    expect(t.dump()!.items.map((i) => [i.status, i.checked])).toEqual([['installed', false], ['none', true], ['installed', false]]);
  });

  it('the confirm step names the shell the status line will run in, only when the status line is written', async () => {
    for (const shell of ['bash', 'powershell'] as const) {
      const t = await opened(data('missing', 'none', 'missing', { shell }));
      t.press('Enter');
      expect(t.text().slice(2)).toEqual([
        '要寫入這些檔案（會先備份）：',
        '  ・~/.claude/settings.json（Claude Code hook、Claude Code 狀態列）',
        '  ・~/.gemini/config/hooks.json（agy hook）',
        SETUP_TEXT.confirmShell(shell),
        'Enter 確定寫入 · Esc 返回',
      ]);
    }
    expect(SETUP_TEXT.confirmShell('bash')).toContain('Git Bash');
    expect(SETUP_TEXT.confirmShell('powershell')).toContain('PowerShell');
    const remove = await opened(DONE);
    times(remove, 'ArrowDown', 4);
    remove.press('Enter');
    expect(remove.text().some((line) => line.startsWith('狀態列會用'))).toBe(false);
  });

  it('Escape on the confirm step goes back to the items, keeping the checks and the cursor', async () => {
    const t = await opened();
    t.press(' ');
    t.press('Enter');
    t.press('Escape');
    expect(t.dump()).toMatchObject({ step: 'items', row: 'hooks', op: null });
    expect(t.dump()!.items.map((i) => i.checked)).toEqual([false, true, true]);
    expect(t.sent).toEqual([]);
    expect(t.dismissed()).toBe(0);
  });

  it('全部拿掉 asks first, then removes everything the office put in', async () => {
    const t = await opened(DONE);
    expect(t.dump()!.items.map((i) => i.checked)).toEqual([false, false, false]);
    times(t, 'ArrowDown', 4);
    expect(t.dump()!.row).toBe('remove');
    t.press('Enter');
    expect(t.dump()).toMatchObject({ step: 'confirm', op: 'remove', files: ['~/.claude/settings.json（Claude Code hook、Claude Code 狀態列）', '~/.gemini/config/hooks.json（agy hook）'] });
    expect(t.text()).toContain('Enter 確定拿掉 · Esc 返回');
    t.press('Enter');
    expect(t.sent.map((s) => s.op)).toEqual(['remove']);
    t.sent[0].reply.resolve({ data: NEW_PC, changed: ['hooks', 'statusline', 'agy'], backups: ['a', 'b'], errors: [] });
    await flush();
    expect(t.text()).toContain('已拿掉：Claude Code hook、Claude Code 狀態列、agy hook');
  });

  it('says why nothing happens: nothing checked to write, nothing of the office to remove', async () => {
    const t = await opened(DONE);
    t.press('Enter');
    expect(t.dump()).toMatchObject({ step: 'items', error: SETUP_TEXT.nothingChecked });
    expect(t.text()).toContain(SETUP_TEXT.nothingChecked);
    const fresh = await opened();
    times(fresh, 'ArrowDown', 4);
    fresh.press('Enter');
    expect(fresh.dump()).toMatchObject({ step: 'items', error: SETUP_TEXT.nothingToRemove });
    expect(fresh.sent).toEqual([]);
  });

  it('an item with nothing to install cannot be checked, and shows [-]', async () => {
    const t = await opened(data('installed', 'other-has-quota', 'not-installed'));
    expect(t.dump()!.items.map((i) => i.checked)).toEqual([false, false, false]);
    t.press(' ');
    expect(t.dump()!.items[0].checked).toBe(false);
    t.press('ArrowDown');
    t.press(' ');
    expect(t.dump()!.items[1].checked).toBe(true);
    t.press('ArrowDown');
    t.press(' ');
    expect(t.dump()!.items[2].checked).toBe(false);
    expect(t.text().slice(2, 5)).toEqual([
      '  [-] Claude Code hook：已設定',
      '  [x] Claude Code 狀態列：你的狀態列已經會記錄額度，不用改（勾選的話會包起來）',
      '▶ [-] agy hook：沒有安裝 agy',
    ]);
  });

  it('closing with Escape or 以後再說 tells main, so the window waits for a change before it opens by itself again', async () => {
    const t = await opened();
    t.press('Escape');
    expect(t.win.isOpen).toBe(false);
    expect(t.dismissed()).toBe(1);
    const later = await opened();
    times(later, 'ArrowDown', 5);
    expect(later.dump()!.row).toBe('later');
    later.press(' ');
    expect(later.win.isOpen).toBe(false);
    expect(later.dismissed()).toBe(1);
  });

  it('the cursor stops at either end', async () => {
    const t = await opened();
    t.press('ArrowUp');
    expect(t.dump()!.row).toBe('hooks');
    times(t, 'ArrowDown', 9);
    expect(t.dump()!.row).toBe('later');
  });

  it('a failed write shows its error, and what it changed before failing', async () => {
    const t = await opened();
    t.press('Enter');
    t.press('Enter');
    t.sent[0].reply.resolve({ data: data('installed', 'ours', 'missing'), changed: ['hooks', 'statusline'], backups: [], errors: ['寫不進 ~/.gemini/config/hooks.json（EPERM），沒有寫入'] });
    await flush();
    expect(t.dump()).toMatchObject({ errors: ['寫不進 ~/.gemini/config/hooks.json（EPERM），沒有寫入'] });
    expect(t.text()).toContain('寫不進 ~/.gemini/config/hooks.json（EPERM），沒有寫入');
    const broken = await opened();
    broken.press('Enter');
    broken.press('Enter');
    broken.sent[0].reply.reject(new Error('ipc down'));
    await flush();
    expect(broken.dump()).toMatchObject({ step: 'items', errors: ['ipc down'] });
  });

  it('a source checkout in default mode: says so, writes nothing, Enter or Escape closes', async () => {
    const t = await opened({ available: false, items: [], shell: null, prompt: false, files: FILES });
    expect(t.dump()).toMatchObject({ step: 'items', available: false, row: null });
    expect(t.text()).toEqual(['模型 hook 設定', SETUP_TEXT.about, SETUP_TEXT.unavailable, 'Esc 關閉']);
    t.press(' ');
    t.press('ArrowDown');
    expect(t.win.isOpen).toBe(true);
    t.press('Enter');
    expect(t.win.isOpen).toBe(false);
    expect(t.sent).toEqual([]);
  });

  it('a read that fails says so and closes with Escape; a late answer to a closed window is dropped', async () => {
    const t = setup();
    t.win.open();
    t.gets[0].reject(new Error('ipc down'));
    await flush();
    expect(t.dump()).toMatchObject({ step: 'failed', error: 'could not read the settings: ipc down' });
    t.press('Escape');
    expect(t.win.isOpen).toBe(false);
    expect(t.dismissed()).toBe(0);
    const late = setup();
    late.win.open();
    late.press('Escape');
    late.gets[0].resolve(NEW_PC);
    await flush();
    expect(late.win.isOpen).toBe(false);
  });
});

describe('itemText', () => {
  it('says each state and what a write does, naming the file as the user knows it', () => {
    const t = (id: SetupItemId, status: SetupStatus) => itemText(item(id, status), FILES);
    expect(t('hooks', 'partial')).toBe('缺 2 個事件 → 補上');
    // Stale for any reason (another install folder, another shell, an agy event missing): one neutral line.
    for (const id of ['hooks', 'statusline', 'agy'] as const) expect(t(id, 'stale')).toBe('和現在的安裝不一致 → 改成現在的寫法');
    expect(t('hooks', 'not-installed')).toBe('還沒用過 Claude Code（沒有 ~/.claude）');
    expect(t('hooks', 'unreadable')).toBe('讀不懂 ~/.claude/settings.json（不是合法的 JSON），不會改它');
    expect(t('agy', 'unreadable')).toBe('讀不懂 ~/.gemini/config/hooks.json（不是合法的 JSON），不會改它');
    expect(t('statusline', 'wrapped')).toBe('已設定（照樣顯示你原本的狀態列，並記錄額度）');
    expect(t('statusline', 'other')).toBe('你的狀態列沒有記錄額度 → 包起來：照樣顯示原本的內容，並記錄額度');
    // An unsupported item says its own reason: which characters, and for which file.
    expect(t('agy', 'unsupported')).toBe('安裝資料夾的路徑有 " 或 %，agy 的指令列寫不進去：請把辦公室裝到別的資料夾');
    expect(t('agy', 'disabled')).toBe('你停用了它（"enabled": false），不用改（勾選的話只把路徑改成現在的位置，仍然停用）');
  });
});

describe('the Codex item (12/10 第 6 點)', () => {
  const withCodex = (codex: SetupItem) => ({ ...NEW_PC, items: [...NEW_PC.items, codex] });

  it('says what it would do and where, and an unsupported one its own reason with no install-folder advice', () => {
    const t = (status: SetupStatus, over: Partial<SetupItem> = {}) => itemText({ ...item('codex', status), ...over }, FILES);
    expect(t('missing')).toBe('未設定 → 加入 9 個事件到 ~/.codex/hooks.json');
    expect(t('not-installed')).toBe('沒有安裝 Codex（沒有 ~/.codex）');
    // A CODEX_HOME outside the home: named by the variable (F5).
    expect(itemText(item('codex', 'not-installed'), { ...FILES, codexHooks: '$CODEX_HOME\\hooks.json' })).toBe('沒有安裝 Codex（沒有 $CODEX_HOME）');
    expect(t('installed')).toBe('已設定');
    expect(t('unreadable')).toBe('讀不懂 ~/.codex/hooks.json（不是合法的 JSON），不會改它');
    const reason = '辦公室資料夾的路徑只能有英文字母、數字、. _ - 和中文這類文字；有空格或其他符號時，Codex 的 hook 指令不能加引號，所以裝不了';
    expect(t('unsupported', { reason })).toBe(reason);
  });

  it('the confirm step names Codex hooks.json; once installed the window says to trust the hook with /hooks', async () => {
    const t = await opened(withCodex(item('codex', 'missing')));
    expect(t.text()).toContain('  [x] Codex hook：未設定 → 加入 9 個事件到 ~/.codex/hooks.json');
    expect(t.text()).not.toContain(SETUP_TEXT.codexTrust);
    t.press('Enter');
    expect(t.dump()).toMatchObject({ step: 'confirm', files: ['~/.claude/settings.json（Claude Code hook、Claude Code 狀態列）', '~/.gemini/config/hooks.json（agy hook）', '~/.codex/hooks.json（Codex hook）'] });
    t.press('Enter');
    t.sent[0].reply.resolve({ data: { ...DONE, items: [...DONE.items, item('codex', 'installed')] }, changed: ['hooks', 'statusline', 'agy', 'codex'], backups: [], errors: [] });
    await flush();
    expect(t.text()).toContain('已寫入：Claude Code hook、Claude Code 狀態列、agy hook、Codex hook');
    expect(t.text()).toContain(SETUP_TEXT.codexTrust);
    expect(SETUP_TEXT.codexTrust).toBe('到 Codex 裡輸入 /hooks，把 Pixel Office 的 hook 設成信任（Codex 規定新的 hook 要先信任才會執行）');
  });
});

describe('a click outside the window (12/10 第 8 點)', () => {
  it('closes it from the confirm step, as Escape twice would, and tells main the prompt was answered', async () => {
    const t = await opened();
    t.press('Enter');
    expect(t.dump()).toMatchObject({ step: 'confirm' });
    expect(dismiss(t.win)).toBe(true);
    expect(t.win.isOpen).toBe(false);
    expect(t.dismissed()).toBe(1);
  });

  it('leaves it open while it writes, and closes it once the write is done', async () => {
    const t = await opened();
    times(t, 'Enter', 2);
    expect(t.dump()).toMatchObject({ step: 'busy' });
    expect(dismiss(t.win)).toBe(false);
    expect(t.dump()).toMatchObject({ step: 'busy' });
    t.sent[0].reply.resolve({ data: data('installed', 'installed', 'installed'), changed: ['hooks', 'statusline', 'agy'], backups: [], errors: [] });
    await flush();
    expect(dismiss(t.win)).toBe(true);
  });
});
