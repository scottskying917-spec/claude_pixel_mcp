/** `--doctor`: a read-only report on every data source. Pure over an injected reader, so tests never touch disk. */
import { join } from 'node:path';
import { CUSTOM_SOUND_NAMES, DATA_SOURCE_IDS, displayPath, type DataPaths, type DataSourceId } from './data-paths.ts';
import { describeDrift, oldDriftPath, parseDriftLog, summarizeDrift, type DriftGroup } from './drift.ts';
import { redactHome } from './redact.ts';
import { findAgyGroup, parseAgyUsage, parsePixelEvent, parseStateQuota, parseStatusline, type StatuslineWindow } from './formats.ts';

export interface FsReader {
  /** Null when nothing exists at `path`. */
  stat(path: string): { isDirectory: boolean; mtimeMs: number } | null;
  /** Throws when unreadable. */
  readText(path: string): string;
  /** Throws when unreadable. */
  readDir(path: string): string[];
}

export interface SourceReport {
  id: DataSourceId;
  path: string | null;
  exists: boolean;
  readable: boolean;
  parses: boolean;
  modified: string | null;
  /** What the source says, or why it could not be read. */
  summary: string;
}

export interface DoctorReport {
  version: string;
  mode: DataPaths['mode'];
  dataDir: string | null;
  customSound: boolean;
  sources: SourceReport[];
  /** What the hook and the status line could not read of a CLI's input in the last week (src/shared/drift.ts). */
  drift: { path: string; groups: DriftGroup[] };
}

/** The one fatal config error: `PIXEL_OFFICE_DATA_DIR` set to something that is not a directory. */
export function checkDataDir(dataDir: string | undefined, homeDir: string, reader: Pick<FsReader, 'stat'>): string | null {
  if (!dataDir) return null;
  const stat = reader.stat(dataDir);
  if (!stat) return `PIXEL_OFFICE_DATA_DIR does not exist: ${displayPath(dataDir, homeDir)}`;
  if (!stat.isDirectory) return `PIXEL_OFFICE_DATA_DIR is not a directory: ${displayPath(dataDir, homeDir)}`;
  return null;
}

const pct = (n: number) => `${Math.round(n)}%`;
const unixIso = (seconds: number) => new Date(seconds * 1000).toISOString();

const describeClaudeWindow = (label: string, w: StatuslineWindow | undefined) =>
  w ? `${label} ${pct(w.used_percentage)} used (resets ${unixIso(w.resets_at)})` : `${label} n/a`;

/** One-line summaries; each throws FormatError when its source does not parse. */
const SUMMARIZE: Readonly<Record<Exclude<DataSourceId, 'cabinet'>, (text: string) => string>> = {
  statusline(text) {
    const s = parseStatusline(text);
    return `${describeClaudeWindow('5h', s.rate_limits.five_hour)}, ${describeClaudeWindow('7d', s.rate_limits.seven_day)}, updated ${s.updated_at}`;
  },
  agyUsage(text) {
    const group = findAgyGroup(parseAgyUsage(text), 'Gemini 4 Neon');
    if (!group) return 'no Neon/Hydrogen group';
    if (group.buckets.length === 0) return 'Neon/Hydrogen group has no active window';
    const left = group.buckets.map((b) => b.remaining_fraction * 100);
    const windows = group.buckets.map((b) => `${b.window} ${pct(b.remaining_fraction * 100)}`).join(', ');
    return `Neon/Hydrogen ${pct(Math.min(...left))} remaining (${windows})`;
  },
  events(text) {
    const lines = text.split('\n').filter((l) => l.trim() !== '');
    let bad = 0;
    let last: string | null = null;
    for (const line of lines) {
      try {
        const e = parsePixelEvent(line);
        last = `${e.ts} ${e.event}`;
      } catch {
        bad++;
      }
    }
    const summary = `${lines.length} lines, ${bad} unparsable${last ? `, last ${last}` : ''}`;
    // Any unparsable line means the file does not parse, so the doctor flags it as a warning.
    if (bad > 0) throw new Error(summary);
    return summary;
  },
  state(text) {
    const quota = parseStateQuota(text);
    if (quota.length === 0) return 'no exhausted models in 額度';
    return `額度: ${quota.map((q) => `${q.modelId} exhausted until ${q.resetsAt}`).join('; ')}`;
  },
};

function summarizeCabinet(dir: string, reader: FsReader): string {
  const entries = reader.readDir(dir);
  const claudeMd = entries.includes('CLAUDE.md');
  const skillsDir = join(dir, 'skills');
  const skills = reader.stat(skillsDir)?.isDirectory
    ? reader.readDir(skillsDir).filter((name) => reader.stat(join(skillsDir, name, 'SKILL.md'))?.isDirectory === false).sort()
    : [];
  return `CLAUDE.md ${claudeMd ? 'present' : 'missing'}, ${skills.length} skills${skills.length ? ` (${skills.join(', ')})` : ''}`;
}

function inspect(id: DataSourceId, path: string | null, reader: FsReader): Omit<SourceReport, 'id' | 'path'> {
  const none = { exists: false, readable: false, parses: false, modified: null };
  if (path === null) return { ...none, summary: 'not configured (no project; set PIXEL_OFFICE_PROJECT or --project)' };
  const stat = reader.stat(path);
  if (!stat) return { ...none, summary: 'missing' };
  const modified = new Date(stat.mtimeMs).toISOString();
  const expectDir = id === 'cabinet';
  if (stat.isDirectory !== expectDir) return { ...none, exists: true, modified, summary: `expected a ${expectDir ? 'directory' : 'file'}` };
  try {
    if (id === 'cabinet') return { exists: true, readable: true, parses: true, modified, summary: summarizeCabinet(path, reader) };
    const text = reader.readText(path);
    try {
      return { exists: true, readable: true, parses: true, modified, summary: SUMMARIZE[id](text) };
    } catch (error) {
      return { exists: true, readable: true, parses: false, modified, summary: (error as Error).message };
    }
  } catch (error) {
    return { exists: true, readable: false, parses: false, modified, summary: `unreadable: ${(error as Error).message}` };
  }
}

/** The drift file and the one it was last set aside as; a missing or unreadable one holds nothing. */
function readDrift(path: string, reader: FsReader, now: Date): DriftGroup[] {
  const records = [oldDriftPath(path), path].flatMap((file) => {
    try {
      return reader.stat(file)?.isDirectory === false ? parseDriftLog(reader.readText(file)) : [];
    } catch {
      return [];
    }
  });
  return summarizeDrift(records, now);
}

export function runDoctor(version: string, paths: DataPaths, reader: FsReader, now: Date): DoctorReport {
  const customSound = CUSTOM_SOUND_NAMES.some((name) => reader.stat(join(paths.customSoundDir, name))?.isDirectory === false);
  return {
    version,
    mode: paths.mode,
    dataDir: paths.dataDir,
    customSound,
    sources: DATA_SOURCE_IDS.map((id) => ({ id, path: paths.sources[id], ...inspect(id, paths.sources[id], reader) })),
    drift: { path: paths.driftLog, groups: readDrift(paths.driftLog, reader, now) },
  };
}

/** Text for the terminal. Every path shows `~` for the home dir. A source that is not fully OK is a warning. */
export function formatDoctor(report: DoctorReport, homeDir: string): string {
  const show = (p: string | null) => (p === null ? '-' : displayPath(p, homeDir));
  const yes = (b: boolean) => (b ? 'yes' : 'no');
  const lines = [
    `Pixel Office ${report.version} doctor`,
    `mode: ${report.mode}`,
    `data dir: ${report.dataDir === null ? '(none; default paths)' : show(report.dataDir)}`,
    `自訂音效: ${report.customSound ? '有' : '沒有'}`,
  ];
  for (const s of report.sources) {
    const ok = s.exists && s.readable && s.parses;
    lines.push(
      '',
      `[${ok ? 'ok' : 'warn'}] ${s.id}`,
      `  path: ${show(s.path)}`,
      `  exists: ${yes(s.exists)}  readable: ${yes(s.readable)}  parses: ${yes(s.parses)}  modified: ${s.modified ?? '-'}`,
      `  summary: ${redactHome(s.summary, homeDir).replace(/\s+/g, ' ')}`,
    );
  }
  // Input a CLI sent that the office could not read: a CLI update may have changed its format.
  const { groups } = report.drift;
  lines.push('', `[${groups.length ? 'warn' : 'ok'}] cli-format`, `  path: ${show(report.drift.path)}`);
  if (groups.length === 0) lines.push('  summary: every hook and status line input of the last 7 days was read whole');
  else lines.push('  summary: input the office could not read whole in the last 7 days; a repeat within the hour is noted once');
  for (const group of groups) lines.push(`  ${describeDrift(group)}`);
  const warnings = report.sources.filter((s) => !(s.exists && s.readable && s.parses)).length + (groups.length ? 1 : 0);
  lines.push('', warnings ? `${warnings} warning(s)` : 'all sources ok');
  return lines.join('\n');
}
