/**
 * The model switch behind the `model-switch:*` IPC (M2.5, D5). A choice is checked against agy's own list,
 * a NEW terminal opens in the project, and only once it has started is the controller saved and Opus's quota
 * source moved. Any failure leaves the controller as it was. No Electron import: index.ts wires the effects.
 * Since 12/8 a second step picks the conversation: one of this project's, read from agy's or Claude Code's own
 * files (v2 the same evening), a new one, or Claude Code's own picker.
 */
import { basename, isAbsolute } from 'node:path';
import { buildModelOptions, parseControllerId, validateControllerSelection, prefersAgyOpus, type QuotaView } from '../../shared/model-switch.ts';
import { agyConversationRows, claudeConversationRows, validateLaunchChoice } from '../../shared/conversations.ts';
import type { ControllerId, ConversationMenuData, ModelSwitchMenuData, ModelSwitchResult, SwitchLaunchChoice } from '../../shared/types.ts';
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
  /** The bound project, else the last launched one if it still exists; no dialog. */
  knownProject(): string | undefined;
  /** Asks the user for a folder when no project is known; absent in isolated mode, which never shows a dialog. */
  pickProject?(): Promise<string | undefined>;
  /** Starts a new terminal for `controller` in `dir`, as `launch` asks; false or a throw means it did not start. */
  openTerminal(controller: ControllerId, dir: string, launch: SwitchLaunchChoice): Promise<boolean>;
  /** Saves the controller for the next start (`controller.json`). */
  persist(controller: ControllerId): void;
  store: { snapshot(): QuotaView; setController(controller: ControllerId): void };
}

export interface ModelSwitch {
  list(): Promise<ModelSwitchMenuData>;
  /** The second step for the controller `raw` names; rejects anything but a listed controller id. */
  conversations(raw: unknown): Promise<ConversationMenuData>;
  /**
   * `raw` and `rawChoice` come from the renderer: anything but a listed controller id, or a choice it cannot start, is
   * refused. An id to resume must be one the last second step showed for that controller. No choice means a new one.
   */
  select(raw: unknown, rawChoice?: unknown): Promise<ModelSwitchResult>;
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

  /** The controller `raw` names, if a switch may launch it. Only an agy model needs agy's list, so only it waits on agy. */
  async function allowed(raw: unknown): Promise<ControllerId | null> {
    const controller = parseControllerId(raw);
    if (controller === null || controller === 'claude') return controller;
    await deps.agyModels.load();
    return validateControllerSelection(controller, deps.agyModels.allowedIds());
  }

  /** False when the terminal did not start, however `openTerminal` says so: false, a rejection or a plain throw. */
  async function opens(controller: ControllerId, dir: string, launch: SwitchLaunchChoice): Promise<boolean> {
    try {
      return await deps.openTerminal(controller, dir, launch);
    } catch {
      return false;
    }
  }

  async function switchTo(raw: unknown, rawChoice: unknown): Promise<ModelSwitchResult> {
    const controller = await allowed(raw);
    if (controller === null) return failed('not a model in the menu');
    const offer = shown?.controller === controller ? shown : null;
    const launch = validateLaunchChoice(controller, rawChoice, offer?.ids ?? new Set());
    if (launch === null) return failed('not a conversation in the menu');
    const projectDir = deps.knownProject() ?? (deps.pickProject ? await deps.pickProject() : undefined);
    if (projectDir === undefined) return failed(deps.pickProject ? 'no project folder was chosen' : 'no project is bound; start with --project or --launch');
    // Claude Code finds a conversation only from the folder it started in; one gone since runs in the project.
    const startDir = launch.kind === 'resume' ? offer?.startDirs.get(launch.id) : undefined;
    const dir = startDir !== undefined && isAbsolute(startDir) && deps.isDirectory(startDir) ? startDir : projectDir;
    if (!(await opens(controller, dir, launch))) return failed('could not open the terminal');
    if (shown === offer) shown = null;
    try {
      deps.persist(controller);
    } catch {
      return failed('the terminal opened, but the choice could not be saved');
    }
    deps.store.setController(controller);
    return { ok: true, controller };
  }

  return {
    async list() {
      const { models, source, warning } = await deps.agyModels.load();
      const project = deps.knownProject();
      // A drive root (C:\) has an empty basename, so it is shown whole.
      const office = deps.store.snapshot();
      return {
        controller: office.controller,
        options: buildModelOptions(models),
        projectName: project === undefined ? null : basename(project) || project,
        modelsSource: source,
        warning,
        preferAgyOpus: prefersAgyOpus(office),
      };
    },
    async conversations(raw) {
      const ask = ++asked;
      const controller = await allowed(raw);
      if (controller === null) throw new Error('not a model in the menu');
      const project = deps.knownProject();
      // Without a project there is no telling whose conversations are whose: only a new one (and Claude's picker).
      const list: ConversationList =
        project === undefined ? { conversations: [], warning: null } : (controller === 'claude' ? deps.claudeConversations : deps.agyConversations).load(project);
      const rows = controller === 'claude' ? claudeConversationRows(list.conversations) : agyConversationRows(list.conversations);
      const ids = new Set(rows.flatMap((r) => (r.choice.kind === 'resume' ? [r.choice.id] : [])));
      const startDirs = new Map(list.conversations.flatMap((c) => (ids.has(c.id) && c.launchCwd !== null ? [[c.id, c.launchCwd] as const] : [])));
      if (ask === asked) shown = { controller, ids, startDirs };
      return { controller, rows, warning: list.warning };
    },
    async select(raw, rawChoice) {
      if (busy) return failed('a switch is already under way');
      busy = true;
      try {
        return await switchTo(raw, rawChoice);
      } finally {
        busy = false;
      }
    },
  };
}
