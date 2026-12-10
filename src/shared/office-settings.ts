/**
 * The office's own settings (12/10 第 7 點): only whether the tutorial has been seen, so the first start opens it once.
 * `settings.json` next to the app's other files; the data dir's in isolated mode.
 */
import { readFileSync } from 'node:fs';
import { writeTextAtomic } from './launcher.ts';

export interface OfficeSettings {
  tutorialSeen: boolean;
}

/** The settings in `file`; a missing or broken file reads as never seen. */
export function loadOfficeSettings(file: string): OfficeSettings {
  try {
    const value = JSON.parse(readFileSync(file, 'utf8')) as { tutorialSeen?: unknown } | null;
    return { tutorialSeen: value?.tutorialSeen === true };
  } catch {
    return { tutorialSeen: false };
  }
}

/**
 * Writes `settings` over the file's own fields, keeping any it does not know (a later version's), so an older office
 * never drops them (審查 F4). A broken file is replaced. A write that fails throws; main logs it, and the tutorial then
 * opens again on the next start.
 */
export function saveOfficeSettings(file: string, settings: OfficeSettings): void {
  let kept: Record<string, unknown> = {};
  try {
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) kept = raw as Record<string, unknown>;
  } catch {
    // Missing or broken: nothing to keep.
  }
  writeTextAtomic(file, `${JSON.stringify({ ...kept, ...settings }, null, 2)}\n`);
}
