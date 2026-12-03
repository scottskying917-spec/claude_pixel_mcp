export const MODEL_IDS = ['opus', 'neon', 'hydrogen', 'grok', 'sonnet'] as const;
export type ModelId = (typeof MODEL_IDS)[number];

/** Order matches the spritesheet rows. */
export const FACINGS = ['down', 'left', 'right', 'up'] as const;
export type Facing = (typeof FACINGS)[number];

export type AgentState = 'idle' | 'working' | 'delegating' | 'verifying' | 'waiting_user' | 'exhausted';

export interface Tile {
  x: number;
  y: number;
}

export interface OfficeStateDump {
  player: { tile: Tile; facing: Facing; moving: boolean; frame: number };
  creatures: { id: ModelId; tile: Tile; facing: Facing; state: AgentState }[];
}
