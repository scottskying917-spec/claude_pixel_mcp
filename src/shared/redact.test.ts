import { describe, expect, it } from 'vitest';
import { PREVIEW_MAX_CHARS, redactCommand, redactHome, redactSecrets, redactText } from './redact.ts';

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

  it(`cuts to ${PREVIEW_MAX_CHARS} characters with a ... ending`, () => {
    const out = redactText('x'.repeat(500), winHome);
    expect(out).toHaveLength(PREVIEW_MAX_CHARS);
    expect(out.endsWith('...')).toBe(true);
    expect(redactText('y'.repeat(PREVIEW_MAX_CHARS), winHome)).toBe('y'.repeat(PREVIEW_MAX_CHARS));
  });

  it('counts characters, not UTF-16 units, so it never splits one', () => {
    const out = redactText('額度'.repeat(100), winHome);
    expect([...out]).toHaveLength(PREVIEW_MAX_CHARS);
  });

  it('redacts before cutting, so a key on the boundary never leaks half', () => {
    const out = redactText(`${'a '.repeat(55)}sk-ant-api03-AbCdEfGhIjKlMnOpQrSt`, winHome);
    expect(out).not.toMatch(/sk-ant/);
  });
});

describe('redactCommand', () => {
  it('replaces the agy prompt and keeps the flags after it', () => {
    const command = 'agy -p "Read C:\\Users\\demo\\secret-plan.md and review it carefully" --model gemini-4-neon-high --mode plan';
    expect(redactCommand(command, winHome)).toBe('agy -p [prompt] --model gemini-4-neon-high --mode plan');
  });

  it('replaces prompts in single quotes, with escaped quotes, and after --print', () => {
    expect(redactCommand("grok -p 'what do people say about x' --format json", winHome)).toBe('grok -p [prompt] --format json');
    expect(redactCommand('agy --print "say \\"hi\\" twice" --model gemini-4-hydrogen-high', winHome)).toBe(
      'agy --print [prompt] --model gemini-4-hydrogen-high',
    );
    expect(redactCommand('cd C:\\Users\\demo\\proj && claude -p "$(cat .ai/brief.md)"', winHome)).toBe('cd ~\\proj && claude -p [prompt]');
  });

  it('leaves -p alone for other programs', () => {
    expect(redactCommand('mkdir -p build/out', winHome)).toBe('mkdir -p build/out');
  });

  it('still redacts secrets and truncates', () => {
    const out = redactCommand(`GROK_TOKEN=abc grok -p "${'long '.repeat(100)}" ${'--flag '.repeat(30)}`, winHome);
    expect(out.startsWith('GROK_TOKEN=[REDACTED] grok -p [prompt] --flag')).toBe(true);
    expect(out).toHaveLength(PREVIEW_MAX_CHARS);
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

  it.each([
    ['a quoted Windows path', '"C:\\Users\\demo\\bin\\agy.exe" -p "my secret prompt"', '"~\\bin\\agy.exe" -p [prompt]'],
    ['an unquoted Windows path', 'C:\\Users\\demo\\bin\\agy.exe -p "my secret prompt" --model gemini-4-neon-high', '~\\bin\\agy.exe -p [prompt] --model gemini-4-neon-high'],
    ['a forward-slash Windows path', "C:/tools/claude.cmd -p 'my secret prompt'", 'C:/tools/claude.cmd -p [prompt]'],
    ['a POSIX path', '/usr/local/bin/grok -p "my secret prompt"', '/usr/local/bin/grok -p [prompt]'],
    ['a .ps1 shim', 'agy.ps1 -p "my secret prompt"', 'agy.ps1 -p [prompt]'],
    ['a .bat shim', 'grok.bat --print=secretword', 'grok.bat --print=[prompt]'],
    ['a PowerShell call', '& "C:\\Program Files\\Grok\\grok.exe" -p "my secret prompt"', '& "C:\\Program Files\\Grok\\grok.exe" -p [prompt]'],
  ])('hides the prompt of a CLI called by %s', (_name, command, expected) => {
    expect(redactCommand(command, winHome)).toBe(expected);
  });

  it('touches only the delegate in a chain', () => {
    expect(redactCommand('mkdir -p out && agy -p "my secret prompt"', winHome)).toBe('mkdir -p out && agy -p [prompt]');
    expect(redactCommand('agy -p --model gemini-4-neon-high', winHome)).toBe('agy -p --model gemini-4-neon-high');
  });

  it('never reads a prompt that looks like a print flag as a second flag (round 2)', () => {
    expect(redactCommand('agy -p "--print=long secret text" --model gemini-4-neon-high', winHome)).toBe('agy -p [prompt] --model gemini-4-neon-high');
    expect(redactCommand('agy -p "-p" foo', winHome)).toBe('agy -p [prompt] foo');
  });
});
