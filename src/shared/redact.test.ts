import { describe, expect, it } from 'vitest';
import { SUMMARY_MAX_CHARS, folderName, redactHome, redactSecrets, redactText } from './redact.ts';

const winHome = 'C:\\Users\\demo';

describe('redactHome', () => {
  const home = 'C:\\Users\\Someone';

  it('hides a Windows home dir anywhere in free text, any case or separator', () => {
    const text = "ENOENT: open 'c:/USERS/someone/.claude/x.json' (also C:\\Users\\Someone\\y)";
    expect(redactHome(text, home)).toBe("ENOENT: open '~/.claude/x.json' (also ~\\y)");
  });

  it('hides the Git Bash, Cygwin and WSL spellings of a Windows home (found in a real Bash command)', () => {
    const text = 'cd /c/Users/Someone/proj && ls /cygdrive/C/users/someone/a "/mnt/c/Users/Someone"';
    expect(redactHome(text, home)).toBe('cd ~/proj && ls ~/a "~"');
  });

  it('leaves a drive-like path inside a longer word alone', () => {
    expect(redactHome('https://example.com/c/Users/Someone/x', home)).toBe('https://example.com/c/Users/Someone/x');
    expect(redactHome('/d/Users/Someone/x', home)).toBe('/d/Users/Someone/x');
    expect(redactHome('/c/Users/Someone2/x', home)).toBe('/c/Users/Someone2/x');
  });

  it('never cuts a longer name', () => {
    expect(redactHome('C:\\Users\\Someone2\\x', home)).toBe('C:\\Users\\Someone2\\x');
    expect(redactHome('/home/someone-else/x', '/home/someone')).toBe('/home/someone-else/x');
  });

  it('stays case-sensitive for POSIX homes', () => {
    expect(redactHome('/home/someone/x and /HOME/someone/y', '/home/someone')).toBe('~/x and /HOME/someone/y');
  });
});

describe('redactSecrets', () => {
  it.each([
    ['an Anthropic key', 'curl -H x-api-key:sk-ant-api03-AbCdEfGhIjKlMnOpQrSt', 'curl -H x-api-key:[REDACTED]'],
    ['an OpenAI-style key', 'use sk-proj-1234567890abcdefXYZ now', 'use [REDACTED] now'],
    ['a GitHub token', 'git push https://ghp_ABCDEFGHIJKLMNOPQRSTuvwxyz0123@github.com/x', 'git push https://[REDACTED]@github.com/x'],
    ['a fine-grained GitHub token', 'pat github_pat_11ABCDEFG0123456789_abcdefghij', 'pat [REDACTED]'],
    ['a Google API key', 'key AIzaSyA1234567890abcdefghijklmnopqrstu', 'key [REDACTED]'],
    ['an xAI key', 'XAI xai-abcdefghijklmnop1234', 'XAI [REDACTED]'],
    ['a bearer header', 'curl -H "Authorization: Bearer abc.def.ghi-123"', 'curl -H "Authorization: Bearer [REDACTED]"'],
    ['an env assignment', 'GITHUB_TOKEN=abc123 gh pr list', 'GITHUB_TOKEN=[REDACTED] gh pr list'],
    ['a PowerShell env assignment', '$env:ANTHROPIC_API_KEY = "plain-value"', '$env:ANTHROPIC_API_KEY = [REDACTED]'],
    ['a JSON secret', '{"password": "hunter2", "user": "demo-user"}', '{"password": [REDACTED], "user": "demo-user"}'],
    ['a secret flag', 'tool login --token abc123 --verbose', 'tool login --token [REDACTED] --verbose'],
    ['an email address', 'mail demo-user@example.com', 'mail [EMAIL]'],
  ])('hides %s', (_name, input, expected) => {
    expect(redactSecrets(input)).toBe(expected);
  });

  it('leaves ordinary text alone', () => {
    const text = 'npm test -- --max_tokens=4096 && grep sk-short notes.md';
    expect(redactSecrets(text)).toBe(text);
  });
});

describe('redactText', () => {
  it('folds the home dir to ~ and makes the text one line', () => {
    expect(redactText('open C:\\Users\\demo\\proj\\a.ts\n  then\tsave', winHome)).toBe('open ~\\proj\\a.ts then save');
  });

  it('removes hidden characters before it looks for secrets and the home dir, so they cannot split one', () => {
    const out = redactText('key sk-\u200bant-api03-AbCdEfGhIjKlMnOpQrSt at C:\\Users\\d\u00adem\u0007o\\notes', winHome);
    expect(out).not.toMatch(/sk-ant|AbCdEf|demo/);
    expect(out).toContain('~\\notes');
  });

  it(`cuts to ${SUMMARY_MAX_CHARS} characters with a … ending`, () => {
    const out = redactText('x'.repeat(500), winHome);
    expect([...out]).toHaveLength(SUMMARY_MAX_CHARS);
    expect(out.endsWith('…')).toBe(true);
    expect(redactText('y'.repeat(SUMMARY_MAX_CHARS), winHome)).toBe('y'.repeat(SUMMARY_MAX_CHARS));
  });

  it('takes another length when asked', () => {
    expect(redactText('abcdefgh', winHome, 5)).toBe('abcd…');
  });

  it('counts characters, not UTF-16 units, so it never splits one', () => {
    const out = redactText('額度\u{20000}'.repeat(100), winHome);
    expect([...out]).toHaveLength(SUMMARY_MAX_CHARS);
    expect(out).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });

  it('redacts before cutting, so a key on the boundary never leaks half', () => {
    const out = redactText(`${'a '.repeat(15)}sk-ant-api03-AbCdEfGhIjKlMnOpQrSt`, winHome);
    expect(out).not.toMatch(/sk-ant/);
  });

  it('drops control and bidi characters and keeps markup as plain text', () => {
    expect(redactText('跑\u0007測試\u202e\u0000 <b>M2.6</b>\r\n完成', winHome)).toBe('跑測試 <b>M2.6</b> 完成');
  });

  it('reads as empty when only blanks and control characters are left', () => {
    expect(redactText(' \u0001\t\u200b ', winHome)).toBe('');
  });
});

describe('review fixes (M2-U1)', () => {
  it.each([
    ['Basic', 'curl -H "Authorization: Basic dXNlcjpwYXNz" https://api.example.com', 'curl -H "Authorization: Basic [REDACTED]" https://api.example.com'],
    ['Token', "curl -H 'Authorization: Token abc123' x", "curl -H 'Authorization: Token [REDACTED]' x"],
    ['ApiKey', 'curl -H "Authorization: ApiKey k-9f8e7d" x', 'curl -H "Authorization: ApiKey [REDACTED]" x'],
    ['Digest', `curl -H 'Authorization: Digest username="demo", realm="r", response="6629fae4"' x`, "curl -H 'Authorization: Digest [REDACTED]' x"],
    ['an escaped Digest', 'curl -H "Authorization: Digest username=\\"demo\\", response=\\"6629fae4\\"" x', 'curl -H "Authorization: Digest [REDACTED]" x'],
    ['a scheme-less header', 'curl -H "Authorization: dXNlcjpwYXNz" x', 'curl -H "Authorization: [REDACTED]" x'],
    ['a JSON header', '{"Authorization": "Basic dXNlcjpwYXNz", "user": "demo-user"}', '{"Authorization": "Basic [REDACTED]", "user": "demo-user"}'],
    ['a plain-text header', 'Authorization: Basic dXNlcjpwYXNz', 'Authorization: Basic [REDACTED]'],
    ['a proxy header', 'curl -H "Proxy-Authorization: Basic dXNlcjpwYXNz" x', 'curl -H "Proxy-Authorization: Basic [REDACTED]" x'],
    ['a scheme outside a header', 'curl -H "X-Auth: Token abc123def" x', 'curl -H "X-Auth: Token [REDACTED]" x'],
  ])('hides the whole credential of %s', (_name, input, expected) => {
    expect(redactSecrets(input)).toBe(expected);
  });
});

describe('folderName (the project names the HUD and the cards show, M4 D7)', () => {
  it.each([
    ['a project folder', `${winHome}/projects/alpha`, 'alpha'],
    ['a name that is already a folder name', 'beta', 'beta'],
    ['the home folder itself', winHome, '~'],
    ['a folder named like a key', `${winHome}/sk-test-secret-1234567890abcdef`, '[REDACTED]'],
    ['a Git Bash path', '/c/Users/demo/projects/gamma', 'gamma'],
  ])('keeps only the folder of %s', (_name, path, expected) => {
    expect(folderName(path, winHome)).toBe(expected);
  });

  it('is null when nothing visible is left', () => {
    expect(folderName('/', winHome)).toBeNull();
  });
});
