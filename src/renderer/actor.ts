/** Placing and posing a sprite that stands on a tile: the player and every creature use the same sheet layout. */
import type * as Phaser from 'phaser';
import { TILE_SIZE } from '../shared/office.ts';
import { FACINGS, type Facing, type Tile } from '../shared/types.ts';

const COLUMNS_PER_ROW = 3;

/** Where a sprite with origin (0.5, 1) stands on `tile`: bottom center. */
export const tileToPixel = (tile: Tile) => ({ x: tile.x * TILE_SIZE + TILE_SIZE / 2, y: (tile.y + 1) * TILE_SIZE });

/** Art still in production has no texture yet; Phaser then draws its missing-texture box. */
export function showFrame(sprite: Phaser.GameObjects.Sprite, facing: Facing, column: number): void {
  if (sprite.texture.key !== '__MISSING') sprite.setFrame(FACINGS.indexOf(facing) * COLUMNS_PER_ROW + column);
}
