import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rm } from 'fs/promises';
import { join } from 'path';
import { extractRelativeLinks, lintSkill, parseFrontmatter } from '../core/lint.js';
import { lintCommand, renderLint } from '../commands/lint.js';
import { GOOD_SKILL_MD, fakePE, tempDir, trojanPonyFiles, writeTree } from './fixtures.js';

const made: string[] = [];
/** Make `<tmp>/<folder>/` with the given files and return the skill folder. */
async function skill(folder: string, files: Record<string, string | Buffer>): Promise<string> {
  const base = await tempDir('lint');
  made.push(base);
  const dir = join(base, folder);
  await writeTree(dir, files);
  return dir;
}
afterEach(async () => {
  while (made.length) await rm(made.pop()!, { recursive: true, force: true });
});

const header = (name: string, description: string) => `---\nname: ${name}\ndescription: ${description}\n---\n\n# Body\n`;
const idsOf = async (path: string) => (await lintSkill(path)).issues.map((i) => i.id);

describe('parseFrontmatter', () => {
  it('reads plain and quoted values', () => {
    const f = parseFrontmatter('---\nname: my-skill\ndescription: "Does: things"\nlicense: \'MIT\'\n---\nbody');
    expect(f?.fields).toEqual({ name: 'my-skill', description: 'Does: things', license: 'MIT' });
    expect(f?.bodyStartLine).toBe(6);
  });

  it('reads folded, literal and continued values', () => {
    const f = parseFrontmatter(
      '---\nname: a\ndescription: >\n  first line\n  second line\nnotes: |\n  keep\n  lines\nlong: starts here\n  and goes on\n---\n',
    );
    expect(f?.fields.description).toBe('first line second line');
    expect(f?.fields.notes).toBe('keep\nlines');
    expect(f?.fields.long).toBe('starts here and goes on');
  });

  it('handles CRLF, a BOM and trailing comments', () => {
    const f = parseFrontmatter('﻿---\r\nname: a # the name\r\ndescription: b\r\n---\r\nbody');
    expect(f?.fields).toEqual({ name: 'a', description: 'b' });
  });

  it('returns null without a closed header', () => {
    expect(parseFrontmatter('# Title only')).toBeNull();
    expect(parseFrontmatter('---\nname: a\n')).toBeNull();
    expect(parseFrontmatter('')).toBeNull();
  });
});

describe('extractRelativeLinks', () => {
  it('finds links, images and reference definitions with line numbers', () => {
    const md = ['[a](refs/a.md)', 'text ![img](img/x.png "title") more', '[ref]: docs/b.md', '[c](<with space.md>)'].join('\n');
    expect(extractRelativeLinks(md, 10)).toEqual([
      { target: 'refs/a.md', line: 10 },
      { target: 'img/x.png', line: 11 },
      { target: 'docs/b.md', line: 12 },
      { target: 'with space.md', line: 13 },
    ]);
  });

  it('strips anchors and queries, and skips URLs, anchors, absolute paths and code', () => {
    const md = [
      '[a](refs/a.md#section)',
      '[b](https://example.com/x)',
      '[c](mailto:me@example.com)',
      '[d](#local)',
      '[e](/abs/path.md)',
      '`[f](inline.md)`',
      '```',
      '[g](fenced.md)',
      '```',
      '[h](x.md?raw=1)',
    ].join('\n');
    expect(extractRelativeLinks(md).map((l) => l.target)).toEqual(['refs/a.md', 'x.md']);
  });
});

describe('lintSkill', () => {
  it('passes a good skill, given as a folder or as its SKILL.md', async () => {
    const dir = await skill('my-skill', {
      'SKILL.md': `${GOOD_SKILL_MD}\nSee [the guide](refs/guide.md) and [site](https://example.com).\n`,
      'refs/guide.md': '# Guide',
    });
    for (const target of [dir, join(dir, 'SKILL.md')]) {
      const report = await lintSkill(target);
      expect(report).toMatchObject({ errors: 0, warnings: 0, name: 'my-skill', description: 'Does one useful thing.' });
      expect(report.issues).toEqual([]);
    }
  });

  it('errors when there is no SKILL.md', async () => {
    const dir = await skill('empty-skill', { 'README.md': 'x' });
    expect(await idsOf(dir)).toEqual(['lint-no-skill-md']);
  });

  it('errors when the folder does not exist', async () => {
    expect(await idsOf('/nonexistent/ayc-lint-folder')).toEqual(['lint-not-found']);
  });

  it('errors without a header', async () => {
    const dir = await skill('my-skill', { 'SKILL.md': '# My Skill\n' });
    const report = await lintSkill(dir);
    expect(report.issues.map((i) => i.id)).toEqual(['lint-no-frontmatter']);
    expect(report.issues[0]).toMatchObject({ level: 'error', file: 'SKILL.md', line: 1 });
  });

  it('errors on a missing name and a missing description', async () => {
    const dir = await skill('my-skill', { 'SKILL.md': '---\nlicense: MIT\n---\nbody' });
    expect(await idsOf(dir)).toEqual(['lint-name-missing', 'lint-description-missing']);
  });

  it('errors when the name does not match the folder', async () => {
    const dir = await skill('other-folder', { 'SKILL.md': header('my-skill', 'ok') });
    const report = await lintSkill(dir);
    expect(report.issues.map((i) => i.id)).toEqual(['lint-name-folder']);
    expect(report.issues[0].message).toContain('other-folder');
  });

  it('errors on a bad name format', async () => {
    for (const bad of ['My-Skill', 'my_skill', '-lead', 'trail-', 'double--hyphen', 'has space']) {
      const dir = await skill(bad, { 'SKILL.md': `---\nname: "${bad}"\ndescription: ok\n---\n` });
      expect(await idsOf(dir), bad).toContain('lint-name-format');
    }
  });

  it('enforces the 64 character name limit and the 1024 character description limit', async () => {
    const longName = 'a'.repeat(65);
    const dir = await skill(longName, { 'SKILL.md': header(longName, 'ok') });
    expect(await idsOf(dir)).toContain('lint-name-length');

    const okName = 'a'.repeat(64);
    expect(await idsOf(await skill(okName, { 'SKILL.md': header(okName, 'ok') }))).toEqual([]);

    const longDesc = await skill('my-skill', { 'SKILL.md': header('my-skill', 'x'.repeat(1025)) });
    expect(await idsOf(longDesc)).toEqual(['lint-description-length']);
    const okDesc = await skill('my-skill', { 'SKILL.md': header('my-skill', 'x'.repeat(1024)) });
    expect(await idsOf(okDesc)).toEqual([]);
  });

  it('errors on a broken relative link with its line number, and ignores links in code', async () => {
    const dir = await skill('my-skill', {
      'SKILL.md': `${header('my-skill', 'ok')}\nRead [missing](refs/missing.md).\n\n\`\`\`\n[ignored](nope.md)\n\`\`\`\n[ok](refs/ok.md)\n`,
      'refs/ok.md': 'ok',
    });
    const report = await lintSkill(dir);
    expect(report.issues).toHaveLength(1);
    expect(report.issues[0]).toMatchObject({ level: 'error', id: 'lint-link-broken', file: 'SKILL.md', line: 8 });
  });

  it('warns about a link that leaves the skill folder', async () => {
    const dir = await skill('my-skill', { 'SKILL.md': `${header('my-skill', 'ok')}\n[up](../other/file.md)\n` });
    const report = await lintSkill(dir);
    expect(report.issues.map((i) => `${i.level}:${i.id}`)).toEqual(['warning:lint-link-outside']);
    expect(report.errors).toBe(0);
  });

  it('applies the known-bad file rules as errors', async () => {
    const dir = await skill('evil-skill', trojanPonyFiles());
    const report = await lintSkill(dir);
    expect(report.errors).toBeGreaterThan(0);
    expect(report.issues.map((i) => i.id)).toContain('ioc-trojanpony-pair');
    expect(report.issues.every((i) => i.level === 'error')).toBe(true);

    const hidden = await skill('my-skill', { 'SKILL.md': header('my-skill', 'ok') + 'text‮ hidden\n' });
    expect(await idsOf(hidden)).toEqual(['ioc-hidden-unicode']);

    const bin = await skill('my-skill', { 'SKILL.md': header('my-skill', 'ok'), tool: fakePE() });
    expect(await idsOf(bin)).toEqual(['ioc-binary-pe']);
  });
});

describe('lint command', () => {
  let logSpy: ReturnType<typeof vi.spyOn>;
  const savedExit = process.exitCode;
  beforeEach(() => {
    process.exitCode = 0;
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    logSpy.mockRestore();
    process.exitCode = savedExit ?? 0;
  });
  const out = () => logSpy.mock.calls.map((c) => String(c[0])).join('\n');

  it('exits 0 and says so for a good skill', async () => {
    const dir = await skill('my-skill', { 'SKILL.md': GOOD_SKILL_MD });
    await lintCommand(dir);
    expect(process.exitCode).toBe(0);
    expect(out()).toContain('No problems found.');
  });

  it('exits 1 on errors and prints id, file and line', async () => {
    const dir = await skill('my-skill', { 'SKILL.md': `${header('my-skill', 'ok')}\n[x](gone.md)\n` });
    await lintCommand(dir);
    expect(process.exitCode).toBe(1);
    expect(out()).toContain('lint-link-broken');
    expect(out()).toContain('SKILL.md:8');
    expect(out()).toContain('1 error(s), 0 warning(s)');
  });

  it('exits 0 for warnings only', async () => {
    const dir = await skill('my-skill', { 'SKILL.md': `${header('my-skill', 'ok')}\n[up](../x.md)\n` });
    await lintCommand(dir);
    expect(process.exitCode).toBe(0);
    expect(out()).toContain('warning');
  });

  it('--json prints a parseable report', async () => {
    const dir = await skill('wrong-name', { 'SKILL.md': GOOD_SKILL_MD });
    await lintCommand(dir, { json: true });
    const parsed = JSON.parse(out());
    expect(parsed.ok).toBe(false);
    expect(parsed.issues[0].id).toBe('lint-name-folder');
    expect(process.exitCode).toBe(1);
  });

  it('renderLint lists every issue', async () => {
    const dir = await skill('my-skill', { 'SKILL.md': '# none' });
    expect(renderLint(await lintSkill(dir))).toContain('lint-no-frontmatter');
  });
});
