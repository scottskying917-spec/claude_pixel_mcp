import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadOfficeSettings, saveOfficeSettings } from './office-settings.ts';

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-settings-'));
  file = join(dir, 'settings.json');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('office settings (12/10 第 7 點)', () => {
  it('a first start has none: the tutorial reads as not seen', () => {
    expect(loadOfficeSettings(file)).toEqual({ tutorialSeen: false });
  });

  it('remembers the tutorial as seen, as one boolean in settings.json', () => {
    saveOfficeSettings(file, { tutorialSeen: true });
    expect(loadOfficeSettings(file)).toEqual({ tutorialSeen: true });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ tutorialSeen: true });
  });

  it('keeps the fields it does not know when it writes, and replaces a broken file (審查 F4)', () => {
    writeFileSync(file, '{"later":{"x":1},"tutorialSeen":false}');
    saveOfficeSettings(file, { tutorialSeen: true });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ later: { x: 1 }, tutorialSeen: true });
    writeFileSync(file, 'not json');
    saveOfficeSettings(file, { tutorialSeen: true });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ tutorialSeen: true });
  });

  it('reads a broken file, or anything but true, as not seen', () => {
    for (const text of ['not json', 'null', '{"tutorialSeen":"yes"}', '{"tutorialSeen":1}', '[]']) {
      writeFileSync(file, text);
      expect(loadOfficeSettings(file), text).toEqual({ tutorialSeen: false });
    }
  });
});
