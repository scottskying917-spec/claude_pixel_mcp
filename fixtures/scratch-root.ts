/**
 * Where the e2e tests and the verify driver put their scratch dirs, on Windows and Linux alike.
 */
import { mkdirSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';

/** Whether `child` sits inside `parent` (Windows' `relative` already ignores case). */
const isInside = (parent: string, child: string) => {
  const rel = relative(parent, child);
  return rel !== '' && rel.split(sep)[0] !== '..' && !isAbsolute(rel);
};

/**
 * The system temp dir when it sits inside the home dir, as Windows' %TEMP% (~\AppData\Local\Temp) does. Linux's /tmp
 * does not, and the office shows a path under home only as `~`, so a data dir there would show whole: those runs use
 * ~/.cache/<name>, made on first use.
 */
export function scratchRoot(name: string): string {
  if (isInside(homedir(), tmpdir())) return tmpdir();
  const root = join(homedir(), '.cache', name);
  mkdirSync(root, { recursive: true });
  return root;
}
