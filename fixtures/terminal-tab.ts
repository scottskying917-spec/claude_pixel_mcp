/**
 * The tab the office gives a project's terminal (12/10 分頁) when the project's room is the first, so its colour is its
 * own folder's: what e2e and the verify journeys expect in a terminal plan. A room after others may take another
 * colour, so a test of several rooms reads the colour from the dump instead.
 */
import { basename, resolve } from 'node:path';
import { terminalTab, type TerminalTab } from '../src/shared/launcher.ts';
import { roomColor } from '../src/shared/rooms.ts';

export const firstRoomTab = (dir: string): TerminalTab => terminalTab(basename(dir), roomColor(resolve(dir).toLowerCase()))!;
