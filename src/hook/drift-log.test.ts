import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { APP_NAME } from '../shared/data-paths.ts';
import { DRIFT_REPEAT_MS, driftLine, parseDriftLog, type DriftFinding } from '../shared/drift.ts';
import { driftLogPath, recordDrift, type DriftContext } from './drift-log.ts';

const NOW = new Date('2026-12-11T06:00:00Z');
const FINDING: DriftFinding = { source: 'claude', kind: 'missing-field', event: 'Stop', field: 'session_id', keys: ['cwd', 'hook_event_name'], version: null };
const OTHER: DriftFinding = { ...FINDING, field: 'cwd' };

let dir: string;
let data: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-drift-'));
  data = join(dir, 'data');
  mkdirSync(data);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** The run `hours` after NOW. */
const isolated = (hours = 0): DriftContext => ({ env: { PIXEL_OFFICE_DATA_DIR: data }, platform: 'win32', homeDir: join(dir, 'home'), now: new Date(NOW.getTime() + hours * DRIFT_REPEAT_MS) });
const read = (path: string) => parseDriftLog(readFileSync(path, 'utf8'));

describe('recordDrift', () => {
  it('appends one line per finding to the data dir drift.jsonl', () => {
    expect(recordDrift([FINDING, OTHER], isolated())).toEqual([driftLine(FINDING, NOW), driftLine(OTHER, NOW)]);
    expect(read(join(data, 'drift.jsonl')).map((r) => [r.ts, r.field])).toEqual([[NOW.toISOString(), 'session_id'], [NOW.toISOString(), 'cwd']]);
  });

  it('writes the same finding once an hour, however often it is met, so one that repeats cannot push the others out', () => {
    const file = join(data, 'drift.jsonl');
    expect(recordDrift([FINDING, FINDING], isolated())).toHaveLength(1);
    // Met again on every tool call of the hour: not a line more, whatever else the payload holds.
    for (let i = 0; i < 50; i++) expect(recordDrift([{ ...FINDING, keys: ['cwd'], version: '2.2.0' }], isolated(0.99))).toEqual([]);
    // Another finding is not a repeat, and the first is told again once the hour is over.
    expect(recordDrift([FINDING, OTHER], isolated(0.5))).toHaveLength(1);
    expect(recordDrift([FINDING], isolated(1))).toHaveLength(1);
    expect(read(file).map((r) => r.field)).toEqual(['session_id', 'cwd', 'session_id']);
    // A file that holds no line of ours tells of no repeat.
    writeFileSync(file, 'not a drift line\n');
    expect(recordDrift([FINDING], isolated())).toHaveLength(1);
  });

  it('with nothing to say, touches no file', () => {
    expect(recordDrift([], isolated())).toEqual([]);
    expect(existsSync(join(data, 'drift.jsonl'))).toBe(false);
  });

  it('without PIXEL_OFFICE_DATA_DIR, writes beside events.jsonl in the default userData, creating the folder', () => {
    const appData = join(dir, 'Roaming');
    const ctx: DriftContext = { env: { APPDATA: appData }, platform: 'win32', homeDir: join(dir, 'home'), now: NOW };
    expect(driftLogPath(ctx)).toEqual({ path: join(appData, APP_NAME, 'drift.jsonl'), isolated: false });
    recordDrift([FINDING], ctx);
    expect(read(join(appData, APP_NAME, 'drift.jsonl'))).toHaveLength(1);
  });

  it('sets a full file aside as drift.old.jsonl, replacing the one before, so the two never grow past twice the limit', () => {
    const file = join(data, 'drift.jsonl');
    const old = join(data, 'drift.old.jsonl');
    // Full at three lines of either finding: three of the shorter one reach the limit, two of the longer do not.
    const max = driftLine(OTHER, NOW).length * 3;
    for (let hour = 0; hour < 3; hour++) recordDrift([FINDING], isolated(hour), max);
    expect(read(file)).toHaveLength(3);
    expect(existsSync(old)).toBe(false);
    // Full: the three are set aside and the new line starts the file.
    recordDrift([OTHER], isolated(3), max);
    expect(read(old).map((r) => r.field)).toEqual(['session_id', 'session_id', 'session_id']);
    expect(read(file).map((r) => r.field)).toEqual(['cwd']);
    for (let hour = 4; hour < 6; hour++) recordDrift([OTHER], isolated(hour), max);
    recordDrift([FINDING], isolated(6), max);
    expect(read(old).map((r) => r.field)).toEqual(['cwd', 'cwd', 'cwd']);
    expect(read(file).map((r) => r.field)).toEqual(['session_id']);
    expect(statSync(file).size + statSync(old).size).toBeLessThan(2 * max);
  });

  it('a full file that cannot be set aside takes no line: it never grows past its size', () => {
    const file = join(data, 'drift.jsonl');
    // The set-aside name is a folder with something in it, which no rename replaces.
    mkdirSync(join(data, 'drift.old.jsonl'));
    writeFileSync(join(data, 'drift.old.jsonl', 'kept'), '');
    const max = driftLine(FINDING, NOW).length * 2;
    for (let hour = 0; hour < 20; hour++) recordDrift([FINDING], isolated(hour), max);
    expect(read(file)).toHaveLength(2);
    expect(statSync(file).size).toBe(max);
    expect(recordDrift([OTHER], isolated(20), max)).toEqual([]);
    // Once the name is free, the file is set aside and takes lines again.
    rmSync(join(data, 'drift.old.jsonl'), { recursive: true });
    expect(recordDrift([OTHER], isolated(21), max)).toHaveLength(1);
    expect(read(join(data, 'drift.old.jsonl'))).toHaveLength(2);
    expect(read(file).map((r) => r.field)).toEqual(['cwd']);
  });

  it('never throws: a missing isolated data dir, or a folder where the file should be, loses the line', () => {
    expect(recordDrift([FINDING], { ...isolated(), env: { PIXEL_OFFICE_DATA_DIR: join(dir, 'gone') } })).toEqual([]);
    expect(existsSync(join(dir, 'gone'))).toBe(false);
    mkdirSync(join(data, 'drift.jsonl'));
    expect(recordDrift([FINDING], isolated())).toEqual([]);
  });
});
