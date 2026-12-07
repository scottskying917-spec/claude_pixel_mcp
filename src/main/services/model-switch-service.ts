/**
 * The model switch behind the `model-switch:*` IPC (M2.5, D5). A choice is checked against agy's own list,
 * a NEW terminal opens in the project, and only once it has started is the controller saved and Opus's quota
 * source moved. Any failure leaves the controller as it was. No Electron import: index.ts wires the effects.
 */
import { basename } from 'node:path';
import { buildModelOptions, parseControllerId, validateControllerSelection, prefersAgyOpus, type QuotaView } from '../../shared/model-switch.ts';
import type { ControllerId, ModelSwitchMenuData, ModelSwitchResult } from '../../shared/types.ts';
import type { AgyModelsService } from './agy-models-service.ts';

export interface ModelSwitchDeps {
  agyModels: AgyModelsService;
  /** The bound project, else the last launched one if it still exists; no dialog. */
  knownProject(): string | undefined;
  /** Asks the user for a folder when no project is known; absent in isolated mode, which never shows a dialog. */
  pickProject?(): Promise<string | undefined>;
  /** Starts a new terminal for `controller` in `projectDir`; false or a throw means it did not start. */
  openTerminal(controller: ControllerId, projectDir: string): Promise<boolean>;
  /** Saves the controller for the next start (`controller.json`). */
  persist(controller: ControllerId): void;
  store: { snapshot(): QuotaView; setController(controller: ControllerId): void };
}

export interface ModelSwitch {
  list(): Promise<ModelSwitchMenuData>;
  /** `raw` comes from the renderer: anything but a listed controller id is refused. */
  select(raw: unknown): Promise<ModelSwitchResult>;
}

const failed = (error: string): ModelSwitchResult => ({ ok: false, error });

export function createModelSwitch(deps: ModelSwitchDeps): ModelSwitch {
  let busy = false;

  /** The controller `raw` names, if a switch may launch it. Only an agy model needs agy's list, so only it waits on agy. */
  async function allowed(raw: unknown): Promise<ControllerId | null> {
    const controller = parseControllerId(raw);
    if (controller === null || controller === 'claude') return controller;
    await deps.agyModels.load();
    return validateControllerSelection(controller, deps.agyModels.allowedIds());
  }

  /** False when the terminal did not start, however `openTerminal` says so: false, a rejection or a plain throw. */
  async function opens(controller: ControllerId, projectDir: string): Promise<boolean> {
    try {
      return await deps.openTerminal(controller, projectDir);
    } catch {
      return false;
    }
  }

  async function switchTo(raw: unknown): Promise<ModelSwitchResult> {
    const controller = await allowed(raw);
    if (controller === null) return failed('not a model in the menu');
    const projectDir = deps.knownProject() ?? (deps.pickProject ? await deps.pickProject() : undefined);
    if (projectDir === undefined) return failed(deps.pickProject ? 'no project folder was chosen' : 'no project is bound; start with --project or --launch');
    if (!(await opens(controller, projectDir))) return failed('could not open the terminal');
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
    async select(raw) {
      if (busy) return failed('a switch is already under way');
      busy = true;
      try {
        return await switchTo(raw);
      } finally {
        busy = false;
      }
    },
  };
}
