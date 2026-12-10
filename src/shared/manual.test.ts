import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MANUAL_CHAPTER_IDS, manualChapters } from './manual.ts';
import { parseManifest } from './manifest.ts';
import { LOOKS, type Look } from './types.ts';

/** The names the office shows, read from the same manifest the scene loads. */
const manifest = parseManifest(JSON.parse(readFileSync(new URL('../../assets/sprites/manifest.json', import.meta.url), 'utf8')));
const realName = (id: Look) => manifest.find((s) => s.id === `creature_${id}`)!.name;
const all = (nameOf: (id: Look) => string) =>
  manualChapters(nameOf)
    .map((c) => `${c.title}\n${c.summary}\n${c.body}`)
    .join('\n');

describe('manualChapters', () => {
  it('has every chapter, in order, each with a title, a summary and a body', () => {
    const chapters = manualChapters(realName);
    expect(chapters.map((c) => c.id)).toEqual([...MANUAL_CHAPTER_IDS]);
    expect(chapters.map((c) => c.title)).toEqual(['怎麼走路', '辦公室裡的東西', '角色和顏色', 'AI 找我', '分工板', '第一次設定', '登入模型', '常見問題']);
    for (const c of chapters) {
      expect(c.title.trim()).not.toBe('');
      expect(c.summary.trim()).not.toBe('');
      expect(c.body.trim().length).toBeGreaterThan(40);
    }
  });

  it("names every look by the manifest's name with its model, in the creatures chapter", () => {
    const creatures = manualChapters(realName).find((c) => c.id === 'creatures')!.body;
    for (const look of LOOKS) expect(creatures).toMatch(new RegExp(`${realName(look)}（[A-Z][a-z]+，`));
  });

  it('writes no creature name of its own: other names in the manifest show instead', () => {
    const text = all((id) => `Test${id}`);
    for (const look of LOOKS) expect(text).not.toContain(realName(look));
    for (const look of LOOKS) expect(text).toContain(`Test${look}`);
  });

  it('covers the keys, the mouse, the one-click setup, both hook snippets and where they go', () => {
    const byId = new Map(manualChapters(realName).map((c) => [c.id, c.body]));
    expect(byId.get('walking')).toMatch(/方向鍵[\s\S]*滑鼠左鍵/);
    expect(byId.get('objects')).toMatch(/按 M/);
    // The menu's two steps and the click outside a window (12/10 第 8、9 點).
    for (const part of ['「切換模型」', '偵測模型中…', '已更新', 'Esc 回到選單']) expect(byId.get('objects')).toContain(part);
    // The menu's 「使用說明」 opens the picture tutorial, whose last page comes back here (12/10 第 7 點).
    for (const part of ['新手教學', '最後一頁按 Enter 打開這份完整的說明', '第一次啟動時，新手教學會自動開一次']) expect(byId.get('objects')).toContain(part);
    expect(byId.get('walking')).toContain('點視窗外面的任何地方，就會關掉視窗');
    const setup = byId.get('setup')!;
    for (const part of ['%APPDATA%\\claude-pixel-office\\hook-snippet.json', '~/.claude/settings.json', 'agy-hook-snippet.json', '~/.gemini/config/hooks.json', '"pixel-office"', 'npm run -s hook-snippet -- --agy']) {
      expect(setup).toContain(part);
    }
    for (const part of ['模型 hook 設定', '寫入勾選的項目', '再按一次 Enter 才會寫入', '.pixel-office-backup-', '包起來', '以後再說', '全部拿掉', '按 M', '只留下 --model 寫的模型 id']) expect(setup).toContain(part);
    const faq = byId.get('faq')!;
    expect(faq).toContain('移除時會問你要不要一起拿掉');
    expect(faq).toContain('辦公室不會自己去改');
  });

  it('is written for the person using the office: no internal names, source paths or full paths', () => {
    const text = all(realName);
    expect(text).not.toMatch(/PIXEL_OFFICE_|src\/|\.ts\b|[A-Za-z]:[\\/]|\bundefined\b|\bnull\b/);
  });
});
