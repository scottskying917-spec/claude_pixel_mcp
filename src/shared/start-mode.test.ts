import { describe, expect, it } from 'vitest';
import { startMode } from './start-mode.ts';

const argv = (...flags: string[]) => ['C:\\app\\Pixel Office.exe', ...flags];

describe('startMode (M6 D3)', () => {
  it('runs the hook, the doctor and the state dump by their flags, the hook first', () => {
    expect(startMode(argv('--hook'), true)).toBe('hook');
    expect(startMode(argv('--hook', '--launch'), false)).toBe('hook');
    expect(startMode(argv('--doctor', '--launch'), true)).toBe('doctor');
    expect(startMode(argv('--dump-state'), true)).toBe('dump-state');
  });

  it('--unsetup takes the office out of the settings, packaged or not, before any other mode but the hook', () => {
    expect(startMode(argv('--unsetup'), true)).toBe('unsetup');
    expect(startMode(argv('--unsetup', '--doctor'), false)).toBe('unsetup');
    expect(startMode(argv('--hook', '--unsetup'), true)).toBe('hook');
    expect(startMode(argv('--out', '--unsetup'), true)).toBe('launch');
  });

  it('a packaged app with no mode flag launches: a double-click picks a project and opens Claude Code', () => {
    expect(startMode(argv(), true)).toBe('launch');
    expect(startMode(argv('--project', 'C:\\work\\alpha'), true)).toBe('launch');
    // The installer restarts the app with --updated after an update: launch decides what that opens.
    expect(startMode(argv('--updated'), true)).toBe('launch');
  });

  it('in development only --launch launches; anything else opens the office', () => {
    expect(startMode(argv('--launch'), false)).toBe('launch');
    expect(startMode(argv(), false)).toBe('office');
    expect(startMode(argv('--project', 'C:\\work\\alpha'), false)).toBe('office');
  });

  it('never reads the value of --project or --out as a mode, so `--project --hook` stays a usage error, not a hook waiting on stdin', () => {
    expect(startMode(argv('--project', '--hook'), false)).toBe('office');
    expect(startMode(argv('--project', '--hook'), true)).toBe('launch');
    expect(startMode(argv('--out', '--doctor'), false)).toBe('office');
    expect(startMode(argv('--project', 'hook'), false)).toBe('office');
    expect(startMode(argv('--project', 'C:\\a', '--hook'), false)).toBe('hook');
  });
});
