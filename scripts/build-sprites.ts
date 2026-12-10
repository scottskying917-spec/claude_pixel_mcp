/**
 * Build PNG spritesheets from text pixel grids (assets/art-src/*.sprite.json).
 *
 * Usage:
 *   node scripts/build-sprites.ts                 validate, then write assets/sprites/
 *   node scripts/build-sprites.ts --check         validate only, write nothing
 *   node scripts/build-sprites.ts --preview DIR   also write 4x previews and an animated index.html to DIR
 *   --src DIR / --out DIR                         override the input and output folders
 *
 * Sheet layout: rows down, left, right, up; columns idle, step_a, step_b.
 * A sprite with `base` is a variant: another sprite's frames in the colours its own `palette` swaps (same animal,
 * another model of the same family).
 * Exit code 1 if any sprite fails validation.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIRECTIONS = ["down", "left", "right", "up"] as const;
const STEPS = ["idle", "step_a", "step_b"] as const;
const MAX_FEET_DRIFT = 2.0;
const PREVIEW_SCALE = 4;

type Rgba = [number, number, number, number];
type FrameSpec = {
  rows?: string[];
  mirror?: string;
  base?: string;
  body_bob_y?: number;
  bob_end_row?: number;
  patch?: Record<string, string>;
};
export type Sprite = {
  id: string;
  name: string;
  license: string;
  width: number;
  height: number;
  palette: Map<string, Rgba>;
  grid: Map<string, string[]>;
};

class SpriteError extends Error {}

function parseColor(value: unknown): Rgba {
  const hex = typeof value === "string" ? value.replace(/^#/, "") : "";
  if (!/^([0-9a-f]{6}|[0-9a-f]{8})$/i.test(hex)) throw new SpriteError(`bad color ${JSON.stringify(value)}`);
  const channels = hex.match(/../g)!.map((pair) => parseInt(pair, 16));
  return [channels[0], channels[1], channels[2], channels[3] ?? 255];
}

function checkRows(rows: unknown, width: number, height: number, palette: Map<string, Rgba>, where: string): string[] {
  if (!Array.isArray(rows) || rows.length !== height) {
    throw new SpriteError(`${where}: expected ${height} rows, got ${Array.isArray(rows) ? rows.length : typeof rows}`);
  }
  rows.forEach((row, index) => {
    if (typeof row !== "string" || row.length !== width) {
      throw new SpriteError(`${where} row ${index}: expected ${width} chars, got ${typeof row === "string" ? row.length : typeof row}`);
    }
    const unknown = [...new Set(row)].filter((ch) => !palette.has(ch)).sort();
    if (unknown.length) throw new SpriteError(`${where} row ${index}: characters not in palette: ${unknown.join("")}`);
  });
  return rows as string[];
}

function expandFrame(name: string, frames: Record<string, FrameSpec>, sprite: Pick<Sprite, "width" | "height" | "palette">, seen: string[] = []): string[] {
  const { width, height, palette } = sprite;
  if (seen.includes(name)) throw new SpriteError(`circular reference: ${[...seen, name].join(" -> ")}`);
  const spec = frames[name];
  if (!spec || typeof spec !== "object") throw new SpriteError(`missing frame '${name}'`);
  const chain = [...seen, name];
  if (spec.rows) return [...checkRows(spec.rows, width, height, palette, name)];
  if (spec.mirror) return expandFrame(spec.mirror, frames, sprite, chain).map((row) => [...row].reverse().join(""));
  if (spec.base) {
    let rows = expandFrame(spec.base, frames, sprite, chain);
    const bob = spec.body_bob_y ?? 0;
    if (bob !== 0 && bob !== -1) throw new SpriteError(`${name}: body_bob_y must be 0 or -1`);
    if (bob === -1) {
      const end = spec.bob_end_row;
      if (!Number.isInteger(end) || end! < 1 || end! >= height) throw new SpriteError(`${name}: bob_end_row must be an int in 1..${height - 1}`);
      if (rows[0].replaceAll(".", "") !== "") throw new SpriteError(`${name}: row 0 of its base must be transparent to bob up`);
      rows = [...rows.slice(1, end! + 1), rows[end!], ...rows.slice(end! + 1)];
    }
    for (const [key, row] of Object.entries(spec.patch ?? {})) {
      const index = Number(key);
      if (!/^\d+$/.test(key) || index >= height) throw new SpriteError(`${name}: patch row '${key}' out of range`);
      rows[index] = checkRows([row], width, 1, palette, `${name} patch ${key}`)[0];
    }
    return rows;
  }
  throw new SpriteError(`${name}: frame needs rows, mirror, or base`);
}

function centroidX(rows: string[], palette: Map<string, Rgba>): number | null {
  const xs = rows.flatMap((row) => [...row].flatMap((ch, x) => (palette.get(ch)![3] > 0 ? [x] : [])));
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

/** Centroid shift measured only over the rows the step frame changed (the feet). */
function feetDrift(idle: string[], step: string[], palette: Map<string, Rgba>): number {
  const bobShifted = [...idle.slice(1), idle[idle.length - 1]];
  const changed = step.flatMap((row, y) => (row !== idle[y] && row !== bobShifted[y] ? [y] : []));
  if (!changed.length) return 0;
  const stepX = centroidX(changed.map((y) => step[y]), palette);
  const idleX = centroidX(changed.map((y) => idle[y]), palette);
  if (stepX === null || idleX === null) return stepX === idleX ? 0 : Infinity;
  return Math.abs(stepX - idleX);
}

/** A source file's JSON: what `loadSprites` builds the sprites from. */
export interface SpriteSource {
  file: string;
  data: unknown;
}

/**
 * A variant (`base` names another sprite's id) is that sprite recoloured: its size and frames, its palette with the
 * colours the variant lists swapped. A variant lists only colours its base has, and never frames, a size or another
 * variant as its base.
 */
function expandVariant(data: any, byId: ReadonlyMap<string, any>): any {
  if (data?.base === undefined) return data;
  if (typeof data.base !== "string") throw new SpriteError("base must be another sprite's id");
  const base = byId.get(data.base);
  if (base === undefined) throw new SpriteError(`base '${data.base}' is not a sprite`);
  if (base.base !== undefined) throw new SpriteError(`base '${data.base}' is itself a variant`);
  if (data.frames !== undefined || data.size !== undefined) throw new SpriteError("a variant takes its frames and size from its base");
  const swaps = data.palette ?? {};
  if (typeof swaps !== "object") throw new SpriteError("palette must map characters to colors");
  const unknown = Object.keys(swaps).filter((ch) => !Object.hasOwn(base.palette ?? {}, ch));
  if (unknown.length) throw new SpriteError(`palette swaps characters its base has not: ${unknown.join("")}`);
  return { ...base, id: data.id, name: data.name, concept: data.concept, license: data.license ?? base.license, palette: { ...base.palette, ...swaps } };
}

function parseSprite(data: any, fallbackId: string): Sprite {
  const [width, height] = Array.isArray(data?.size) ? data.size : [];
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) throw new SpriteError("size must be [width, height]");
  if (!data.palette || typeof data.palette !== "object" || Object.keys(data.palette).some((k) => [...k].length !== 1)) {
    throw new SpriteError("palette must map single characters to colors");
  }
  const palette = new Map<string, Rgba>(Object.entries(data.palette).map(([ch, color]) => [ch, parseColor(color)]));
  const frames: Record<string, FrameSpec> = data.frames ?? {};
  const grid = new Map<string, string[]>();
  for (const direction of DIRECTIONS) {
    for (const step of STEPS) grid.set(`${direction}_${step}`, expandFrame(`${direction}_${step}`, frames, { width, height, palette }));
  }
  for (const direction of DIRECTIONS) {
    const idle = grid.get(`${direction}_idle`)!;
    if (idle[height - 1].replaceAll(".", "") === "") throw new SpriteError(`${direction}_idle: feet must touch the bottom row`);
    for (const step of ["step_a", "step_b"]) {
      const drift = feetDrift(idle, grid.get(`${direction}_${step}`)!, palette);
      if (drift > MAX_FEET_DRIFT) throw new SpriteError(`${direction}_${step}: feet drift ${drift.toFixed(1)}px from idle (max ${MAX_FEET_DRIFT})`);
    }
  }
  const id = typeof data.id === "string" && data.id ? data.id : fallbackId;
  return { id, name: data.name ?? "", license: data.license ?? "", width, height, palette, grid };
}

const fileId = (file: string) => file.split(/[\\/]/).pop()!.split(".")[0];

/** Every source that validates, its variants expanded, and why each other one failed. */
export function loadSprites(sources: readonly SpriteSource[]): { sprites: Sprite[]; errors: { file: string; message: string }[] } {
  const byId = new Map(sources.map(({ file, data }) => [typeof (data as any)?.id === "string" && (data as any).id ? (data as any).id : fileId(file), data as any]));
  const sprites: Sprite[] = [];
  const errors: { file: string; message: string }[] = [];
  for (const { file, data } of sources) {
    try {
      sprites.push(parseSprite(expandVariant(data, byId), fileId(file)));
    } catch (error) {
      if (!(error instanceof SpriteError)) throw error;
      errors.push({ file, message: error.message });
    }
  }
  return { sprites, errors };
}

function renderSheet(sprite: Sprite, scale = 1): { width: number; height: number; pixels: Buffer } {
  const width = sprite.width * STEPS.length * scale;
  const height = sprite.height * DIRECTIONS.length * scale;
  const pixels = Buffer.alloc(width * height * 4);
  DIRECTIONS.forEach((direction, rowIndex) => {
    STEPS.forEach((step, colIndex) => {
      sprite.grid.get(`${direction}_${step}`)!.forEach((row, y) => {
        [...row].forEach((ch, x) => {
          const rgba = sprite.palette.get(ch)!;
          for (let dy = 0; dy < scale; dy++) {
            for (let dx = 0; dx < scale; dx++) {
              const px = (colIndex * sprite.width + x) * scale + dx;
              const py = (rowIndex * sprite.height + y) * scale + dy;
              pixels.set(rgba, (py * width + px) * 4);
            }
          }
        });
      });
    });
  });
  return { width, height, pixels };
}

export function encodePng(width: number, height: number, rgba: Buffer): Buffer {
  const chunk = (tag: string, body: Buffer) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(body.length);
    const typed = Buffer.concat([Buffer.from(tag, "ascii"), body]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(typed) >>> 0);
    return Buffer.concat([head, typed, crc]);
  };
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

function writePreview(sprites: Sprite[], outDir: string): void {
  mkdirSync(outDir, { recursive: true });
  const cards = sprites.map((sprite) => {
    const { width, height, pixels } = renderSheet(sprite, PREVIEW_SCALE);
    const file = `${sprite.id}@${PREVIEW_SCALE}x.png`;
    writeFileSync(join(outDir, file), encodePng(width, height, pixels));
    const fw = sprite.width * PREVIEW_SCALE;
    const fh = sprite.height * PREVIEW_SCALE;
    const cells = DIRECTIONS.map((_, r) =>
      `<div class="s" data-w="${fw}" data-h="${fh}" data-r="${r}" style="width:${fw}px;height:${fh}px;background-image:url('${file}');background-position:0 -${r * fh}px"></div>`).join("");
    return `<div class="card"><h2>${sprite.id}：${sprite.name}</h2><div class="row light">${cells}</div><div class="row dark">${cells}</div></div>`;
  });
  writeFileSync(join(outDir, "index.html"), `<!DOCTYPE html>
<html lang="zh-Hant"><head><meta charset="utf-8"><title>Sprite preview</title>
<style>
body{font-family:system-ui,sans-serif;background:#f4efe6;color:#2a2633;margin:24px}
.card{display:inline-block;margin:0 24px 24px 0;vertical-align:top}
.row{display:flex;gap:8px;padding:10px;border-radius:8px}
.light{background:#e9dcc4}.dark{background:#3b3a4a}
.s{image-rendering:pixelated;background-repeat:no-repeat}
h2{font-size:15px;margin:0 0 4px}
</style></head><body>
<h1 style="font-size:18px">角色預覽（${PREVIEW_SCALE} 倍；每格依序是 下、左、右、上 的走路動畫）</h1>
${cards.join("\n")}
<script>
const seq=[0,1,0,2];let t=0;
setInterval(()=>{t=(t+1)%4;document.querySelectorAll('.s').forEach(el=>{
  el.style.backgroundPosition=\`-\${seq[t]*el.dataset.w}px -\${el.dataset.r*el.dataset.h}px\`;});},160);
</script></body></html>
`, "utf8");
}

function main(argv: string[]): number {
  const flag = (name: string) => {
    const index = argv.indexOf(name);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const check = argv.includes("--check");
  const srcDir = resolve(flag("--src") ?? join(ROOT, "assets", "art-src"));
  const outDir = resolve(flag("--out") ?? join(ROOT, "assets", "sprites"));
  const previewDir = flag("--preview");

  let sources: string[] = [];
  try {
    sources = readdirSync(srcDir).filter((f) => f.endsWith(".sprite.json")).sort().map((f) => join(srcDir, f));
  } catch {
    /* reported below */
  }
  if (!sources.length) {
    console.error(`no *.sprite.json in ${srcDir}`);
    return 1;
  }
  const read: SpriteSource[] = [];
  let failed = false;
  for (const path of sources) {
    const file = path.split(/[\\/]/).pop()!;
    try {
      read.push({ file, data: JSON.parse(readFileSync(path, "utf8")) });
    } catch (error) {
      failed = true;
      console.error(`FAIL  ${file}: cannot read JSON: ${(error as Error).message}`);
    }
  }
  const { sprites, errors } = loadSprites(read);
  for (const { file } of read) {
    const error = errors.find((e) => e.file === file);
    if (error) console.error(`FAIL  ${file}: ${error.message}`);
    else console.log(`ok    ${file}`);
  }
  failed ||= errors.length > 0;
  if (failed || check) return failed ? 1 : 0;

  mkdirSync(outDir, { recursive: true });
  const manifest = { layout: { rows: DIRECTIONS, columns: STEPS, animation: [0, 1, 0, 2] }, sprites: [] as object[] };
  for (const sprite of sprites) {
    const { width, height, pixels } = renderSheet(sprite);
    const file = `${sprite.id}.png`;
    writeFileSync(join(outDir, file), encodePng(width, height, pixels));
    manifest.sprites.push({ id: sprite.id, name: sprite.name, file, license: sprite.license, frameWidth: sprite.width, frameHeight: sprite.height });
  }
  writeFileSync(join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
  console.log(`wrote ${sprites.length} sheets to ${outDir}`);
  if (previewDir) {
    writePreview(sprites, resolve(previewDir));
    console.log(`preview: ${join(resolve(previewDir), "index.html")}`);
  }
  return 0;
}

// Only as a script: build-icon.ts imports encodePng from here.
if (resolve(process.argv[1] ?? "").toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) process.exitCode = main(process.argv.slice(2));
