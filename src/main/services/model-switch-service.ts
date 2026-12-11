/**
 * The model switch behind the `model-switch:*` IPC (M2.5, D5). A choice is checked against agy's own list,
 * a NEW terminal opens in the project, and only once it has started is the controller saved and Opus's quota
 * source moved. Any failure leaves the controller as it was. No Electron import: index.ts wires the effects.
 * Since 12/8 a second step picks the conversation: one of this project's, read from agy's or Claude Code's own
 * files (v2 the same evening), a new one, or Claude Code's own picker. Since 12/9 a switch to Claude Code may carry its
 * model and effort (`ClaudeLaunch`), which only change its command line and are saved beside the controller. Since
 * 第 4 點 Codex is a controller too, offered once it is installed and refused while its last check said logged out.
 */
import { basename, isAbsolute } from 'node:path';
import { CODEX_LOGIN_FIRST, buildModelRows, parseClaudeLaunch, parseCodexLaunch, parseControllerId, validateControllerSelection, prefersAgyOpus, type CodexAccount, type CurrentModel, type QuotaView } from '../../shared/model-switch.ts';
import { CODEX_CONVERSATION_ROWS, agyConversationRows, claudeConversationRows, validateLaunchChoice } from '../../shared/conversations.ts';
import type { ClaudeLaunch, CodexLaunch, ControllerId, ConversationMenuData, ModelSwitchMenuData, ModelSwitchResult, SwitchLaunchChoice } from '../../shared/types.ts';
import type { ConversationList, ConversationSource } from './agy-conversations-service.ts';
import type { AgyModelsService } from './agy-models-service.ts';

export interface ModelSwitchDeps {
  agyModels: AgyModelsService;
  /** This project's agy conversations. */
  agyConversations: ConversationSource;
  /** This project's Claude Code conversations, each with the folder it started in. */
  claudeConversations: ConversationSource;
  /** A folder that exists: where a resumed Claude Code conversation may run. */
  isDirectory(path: string): boolean;
  /** The current room's project folder, if it still exists (12/10 第 11 點); no dialog. */
  knownProject(): string | undefined;
  /** The current room's name as its tab shows it, so twin folders of one name are told apart (優化第 4 點); null for none. */
  projectLabel(): string | null;
  /** Asks the user for a folder when no project is known; absent in isolated mode, which never shows a dialog. */
  pickProject?(): Promise<string | undefined>;
  /**
   * Starts a new terminal for `controller` in `dir`, as `launch` asks, Claude Code and Codex as their launch says, for
   * the project in `projectDir` (`dir` too, unless a resumed conversation runs where it started); false or a throw means
   * it did not start.
   */
  openTerminal(controller: ControllerId, dir: string, launch: SwitchLaunchChoice, claude: ClaudeLaunch | null, codex: CodexLaunch | null, projectDir: string): Promise<boolean>;
  /** The current room's last Claude Code and Codex launches (`controller.json`); null when none was saved. */
  saved(): Pick<CurrentModel, 'claude' | 'codex'>;
  /** Whether Codex is on PATH, and its login as last checked (第 4 點). */
  codexAccount(): CodexAccount;
  /** Runs Codex's status command now. */
  checkCodex(): Promise<CodexAccount>;
  /** Saves the current room's controller and last launches for the next start (`controller.json`). */
  persist(saved: CurrentModel): void;
  store: { snapshot(): QuotaView; setController(controller: ControllerId, claude: ClaudeLaunch | null): void };
}

export interface ModelSwitch {
  /**
   * The last answers, at once: agy's cached models and Codex's login as last checked. `refresh` detects again (12/10
   * 第 9 點): agy is asked for its models past the cache (D7), and an installed Codex for its login, side by side.
   */
  list(options?: { refresh?: boolean }): Promise<ModelSwitchMenuData>;
  /** The second step for the controller `raw` names; rejects anything but a listed controller id. */
  conversations(raw: unknown): Promise<ConversationMenuData>;
  /**
   * `raw`, `rawChoice`, `rawClaude` and `rawCodex` come from the renderer: anything but a listed controller id, or a choice it cannot start, is
   * refused. An id to resume must be one the last second step showed for that controller. No choice means a new one.
   * `rawClaude` must be a whitelisted model and effort, and only with Claude Code; none starts Claude Code as before.
   * `rawCodex` likewise an effort, and only with Codex.
   */
  select(raw: unknown, rawChoice?: unknown, rawClaude?: unknown, rawCodex?: unknown): Promise<ModelSwitchResult>;
  /**
   * Whether a terminal may start `controller` with no menu in between (a room's 「＋」, 12/10 第 11 點): the checks a
   * switch makes, an agy model in agy's list and Codex on PATH, with Codex's login as last checked, none run now.
   */
  mayStart(controller: ControllerId): Promise<boolean>;
}

const failed = (error: string): ModelSwitchResult => ({ ok: false, error });

export function createModelSwitch(deps: ModelSwitchDeps): ModelSwitch {
  let busy = false;
  /**
   * The latest second step: its controller, the ids its rows offered, and for Claude Code the folder each started in.
   * A resume may use only those ids, under that controller, and runs where main read, never where the renderer says.
   * A terminal that opened uses it up.
   */
  let shown: { controller: ControllerId; ids: ReadonlySet<string>; startDirs: ReadonlyMap<string, string> } | null = null;
  /** Numbers each `conversations()` call: only the latest may set `shown`, however the replies arrive. */
  let asked = 0;

  /** The Codex check under way, shared by the menu and a switch, so they never run two. */
  let codexCheck: Promise<CodexAccount> | null = null;
  const checkCodex = () => (codexCheck ??= deps.checkCodex().finally(() => (codexCheck = null)));
  /** A last check that said logged out is checked again (審查第 8 點), so a login made in a terminal since counts. */
  const staleLogout = (account: CodexAccount) => account.installed && account.login === 'logged_out';

  /** Codex's account for a switch: the last check, or a new one when that said logged out. */
  async function codexAccount(): Promise<CodexAccount> {
    const known = deps.codexAccount();
    return staleLogout(known) ? checkCodex() : known;
  }

  /** Codex's account for a menu that detects again: a new check when it is installed; a failed check keeps the last. */
  async function freshCodexAccount(): Promise<CodexAccount> {
    const known = deps.codexAccount();
    return known.installed ? checkCodex().catch(() => known) : known;
  }

  /**
   * The controller `raw` names, if a switch may launch it. Only an agy model needs agy's list, so only it waits on agy;
   * Codex must be on PATH, as its row is only then.
   */
  async function allowed(raw: unknown): Promise<ControllerId | null> {
    const controller = parseControllerId(raw);
    if (controller === null || controller === 'claude') return controller;
    if (controller === 'codex') return deps.codexAccount().installed ? controller : null;
    await deps.agyModels.load();
    return validateControllerSelection(controller, deps.agyModels.allowedIds());
  }

  /** False when the terminal did not start, however `openTerminal` says so: false, a rejection or a plain throw. */
  async function opens(controller: ControllerId, dir: string, launch: SwitchLaunchChoice, launchClaude: ClaudeLaunch | null, launchCodex: CodexLaunch | null, projectDir: string): Promise<boolean> {
    try {
      return await deps.openTerminal(controller, dir, launch, launchClaude, launchCodex, projectDir);
    } catch {
      return false;
    }
  }

  async function switchTo(raw: unknown, rawChoice: unknown, rawClaude: unknown, rawCodex: unknown): Promise<ModelSwitchResult> {
    const controller = await allowed(raw);
    if (controller === null) return failed('not a model in the menu');
    const launchClaude = rawClaude === undefined ? null : parseClaudeLaunch(rawClaude);
    if (rawClaude !== undefined && (launchClaude === null || controller !== 'claude')) return failed('not a model in the menu');
    const launchCodex = rawCodex === undefined ? null : parseCodexLaunch(rawCodex);
    if (rawCodex !== undefined && (launchCodex === null || controller !== 'codex')) return failed('not a model in the menu');
    if (controller === 'codex' && (await codexAccount()).login === 'logged_out') return failed(CODEX_LOGIN_FIRST);
    const offer = shown?.controller === controller ? shown : null;
    const launch = validateLaunchChoice(controller, rawChoice, offer?.ids ?? new Set());
    if (launch === null) return failed('not a conversation in the menu');
    const projectDir = deps.knownProject() ?? (deps.pickProject ? await deps.pickProject() : undefined);
    if (projectDir === undefined) return failed(deps.pickProject ? 'no project folder was chosen' : 'no project is bound; start with --project or --launch');
    // Claude Code finds a conversation only from the folder it started in; one gone since runs in the project.
    const startDir = launch.kind === 'resume' ? offer?.startDirs.get(launch.id) : undefined;
    const dir = startDir !== undefined && isAbsolute(startDir) && deps.isDirectory(startDir) ? startDir : projectDir;
    if (!(await opens(controller, dir, launch, launchClaude, launchCodex, projectDir))) return failed('could not open the terminal');
    if (shown === offer) shown = null;
    // Claude Code or Codex started without a launch keeps none; a switch to another keeps its last (D5).
    const last = deps.saved();
    const claude = controller === 'claude' ? launchClaude : last.claude;
    const codex = controller === 'codex' ? launchCodex : last.codex;
    try {
      deps.persist({ controller, claude, codex });
    } catch {
      return failed('the terminal opened, but the choice could not be saved');
    }
    deps.store.setController(controller, claude);
    return { ok: true, controller };
  }

  return {
    async list({ refresh = false } = {}) {
      // The quick answer (refresh false) is what main has: it never waits for agy (審查 F1); the detection runs both again.
      const [account, { all, source, warning }] = await Promise.all([refresh ? freshCodexAccount() : deps.codexAccount(), deps.agyModels.load(refresh ? { refresh } : { cached: true })]);
      const project = deps.knownProject();
      // A drive root (C:\) has an empty basename, so it is shown whole.
      const office = deps.store.snapshot();
      return {
        rows: buildModelRows(all, { controller: office.controller, ...deps.saved() }, account),
        projectName: project === undefined ? null : (deps.projectLabel() ?? (basename(project) || project)),
        modelsSource: source,
        warning,
        preferAgyOpus: prefersAgyOpus(office),
        rescanned: refresh,
      };
    },
    async conversations(raw) {
      const ask = ++asked;
      const controller = await allowed(raw);
      if (controller === null) throw new Error('not a model in the menu');
      const project = deps.knownProject();
      // Without a project there is no telling whose conversations are whose: only a new one (and Claude's picker).
      // Codex's own files have no documented format: its rows are fixed and nothing is read.
      const list: ConversationList =
        project === undefined || controller === 'codex' ? { conversations: [], warning: null } : (controller === 'claude' ? deps.claudeConversations : deps.agyConversations).load(project);
      const rows = controller === 'codex' ? [...CODEX_CONVERSATION_ROWS] : controller === 'claude' ? claudeConversationRows(list.conversations) : agyConversationRows(list.conversations);
      const ids = new Set(rows.flatMap((r) => (r.choice.kind === 'resume' ? [r.choice.id] : [])));
      const startDirs = new Map(list.conversations.flatMap((c) => (ids.has(c.id) && c.launchCwd !== null ? [[c.id, c.launchCwd] as const] : [])));
      if (ask === asked) shown = { controller, ids, startDirs };
      return { controller, rows, warning: list.warning };
    },
    async mayStart(controller) {
      return (await allowed(controller)) !== null && (controller !== 'codex' || deps.codexAccount().login !== 'logged_out');
    },
    async select(raw, rawChoice, rawClaude, rawCodex) {
      if (busy) return failed('a switch is already under way');
      busy = true;
      try {
        return await switchTo(raw, rawChoice, rawClaude, rawCodex);
      } finally {
        busy = false;
      }
    },
  };
}
