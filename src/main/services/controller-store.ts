/** `controller.json` in userData: who took over the work last, so a restart keeps Opus's quota source. */
import { readFileSync } from 'node:fs';
import { writeTextAtomic } from '../../shared/launcher.ts';
import { parseControllerId } from '../../shared/model-switch.ts';
import type { ControllerId } from '../../shared/types.ts';

/** The saved controller; a missing, corrupt or invalid file means Claude Code. */
export function loadController(file: string): ControllerId {
  try {
    const saved: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return parseControllerId((saved as { controller?: unknown } | null)?.controller) ?? 'claude';
  } catch {
    return 'claude';
  }
}

export const saveController = (file: string, controller: ControllerId): void => writeTextAtomic(file, `${JSON.stringify({ controller }, null, 2)}\n`);
