export interface SpriteSheet {
  id: string;
  /** The character's name, shown on the inspect card. */
  name: string;
  file: string;
  frameWidth: number;
  frameHeight: number;
}

/** manifest.json is written by scripts/build-sprites.ts; check its shape before trusting it. */
export function parseManifest(data: unknown): SpriteSheet[] {
  const sprites = (data as { sprites?: unknown })?.sprites;
  if (!Array.isArray(sprites)) throw new Error('sprites/manifest.json has no sprites array');
  const positiveInt = (n: unknown) => Number.isInteger(n) && (n as number) > 0;
  return sprites.map((entry: unknown, i) => {
    const s = (entry ?? {}) as Partial<SpriteSheet>;
    const ok =
      typeof entry === 'object' &&
      typeof s.id === 'string' && s.id !== '' &&
      typeof s.name === 'string' && s.name !== '' &&
      // A bare file name: the sheet must sit next to manifest.json in sprites/.
      typeof s.file === 'string' && /^[\w.-]+\.png$/.test(s.file) && !s.file.startsWith('.') &&
      positiveInt(s.frameWidth) && positiveInt(s.frameHeight);
    if (!ok) throw new Error(`sprites/manifest.json entry ${i} is malformed`);
    return s as SpriteSheet;
  });
}
