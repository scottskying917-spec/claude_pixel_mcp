/**
 * The app's entry (package.json `main`, 12/11). A hook run (`<exe> --hook [--codex]`, once for every event of Claude
 * Code, agy and Codex) loads the hook's own modules and nothing of the app: no service, no updater, no Electron API.
 * Every other start loads the app, awaited at the top level so Electron holds `ready` until index.ts has set its paths
 * and switches.
 */
import { startMode } from '../shared/start-mode.ts';

if (startMode(process.argv, true) === 'hook') {
  try {
    const { recordHookFromStdin } = await import('../hook/record-hook.ts');
    await recordHookFromStdin();
  } catch {
    // An install too broken to load the hook: the event is lost, the agent is not disturbed.
  }
  process.exit(0);
}
await import('./index.ts');
