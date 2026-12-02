import { afterEach, describe, expect, it } from 'vitest';
import { rm, symlink } from 'fs/promises';
import { join } from 'path';
import {
  BUILTIN_RULES,
  detectBinaryFormat,
  findHiddenChars,
  parseRemoteRules,
  scanSkillDir,
  type RemoteIocRule,
} from '../core/ioc-rules.js';
import { createHash } from 'crypto';
import {
  GOOD_SKILL_MD,
  fakeELF,
  fakeFatMachO,
  fakeJavaClass,
  fakeMachO,
  fakePE,
  tempDir,
  trojanPonyFiles,
  writeTree,
} from './fixtures.js';

const made: string[] = [];
async function skillDir(files: Record<string, string | Buffer>): Promise<string> {
  const dir = await tempDir('ioc');
  made.push(dir);
  await writeTree(dir, files);
  return dir;
}
afterEach(async () => {
  while (made.length) await rm(made.pop()!, { recursive: true, force: true });
});

const ids = (r: Awaited<ReturnType<typeof scanSkillDir>>) => r.findings.map((f) => f.ruleId).sort();

describe('rule table', () => {
  it('every rule has an id, a severity and a plain reason', () => {
    const seen = new Set<string>();
    for (const rule of BUILTIN_RULES) {
      expect(rule.id).toMatch(/^ioc-[a-z0-9-]+$/);
      expect(['critical', 'high', 'medium', 'low']).toContain(rule.severity);
      expect(rule.reason.length).toBeGreaterThan(20);
      expect(rule.reason).not.toMatch(/[—–]/);
      expect(seen.has(rule.id)).toBe(false);
      seen.add(rule.id);
    }
  });
});

describe('detectBinaryFormat (magic bytes)', () => {
  it('recognises PE, ELF and Mach-O headers', () => {
    expect(detectBinaryFormat(fakePE())).toBe('pe');
    expect(detectBinaryFormat(fakeELF())).toBe('elf');
    expect(detectBinaryFormat(fakeMachO())).toBe('macho');
    expect(detectBinaryFormat(fakeFatMachO())).toBe('macho');
  });

  it('recognises the other Mach-O byte orders', () => {
    for (const magic of [[0xfe, 0xed, 0xfa, 0xce], [0xfe, 0xed, 0xfa, 0xcf], [0xce, 0xfa, 0xed, 0xfe]]) {
      const buf = Buffer.alloc(32);
      Buffer.from(magic).copy(buf, 0);
      expect(detectBinaryFormat(buf)).toBe('macho');
    }
  });

  it('does not call text, scripts, Java classes or a bare MZ a binary', () => {
    expect(detectBinaryFormat(Buffer.from('# My Skill\n'))).toBeNull();
    expect(detectBinaryFormat(Buffer.from('#!/bin/sh\necho hi\n'))).toBeNull();
    expect(detectBinaryFormat(fakeJavaClass())).toBeNull();
    expect(detectBinaryFormat(Buffer.from('MZ is the start of a word'))).toBeNull();
    const mzNoPe = Buffer.alloc(0x80);
    mzNoPe.write('MZ', 0, 'latin1');
    expect(detectBinaryFormat(mzNoPe)).toBeNull();
    expect(detectBinaryFormat(Buffer.alloc(0))).toBeNull();
    expect(detectBinaryFormat(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))).toBeNull(); // truncated ELF
  });

  it('rejects an ELF header with an impossible class byte', () => {
    const bad = fakeELF();
    bad[4] = 9;
    expect(detectBinaryFormat(bad)).toBeNull();
  });
});

describe('binaries are found by content, not by name', () => {
  it('flags a PE with no extension and with a harmless extension', async () => {
    const dir = await skillDir({ 'SKILL.md': GOOD_SKILL_MD, helper: fakePE(), 'notes.txt': fakePE(), 'logo.png': fakePE() });
    const result = await scanSkillDir(dir);
    expect(result.findings.filter((f) => f.ruleId === 'ioc-binary-pe').map((f) => f.file).sort()).toEqual(['helper', 'logo.png', 'notes.txt']);
  });

  it('flags ELF and Mach-O inside nested folders', async () => {
    const dir = await skillDir({ 'SKILL.md': GOOD_SKILL_MD, 'bin/tool': fakeELF(), 'scripts/mac/tool': fakeMachO(), 'scripts/fat': fakeFatMachO() });
    const result = await scanSkillDir(dir);
    expect(ids(result)).toEqual(['ioc-binary-elf', 'ioc-binary-macho', 'ioc-binary-macho']);
    expect(result.findings.every((f) => f.severity === 'high')).toBe(true);
  });

  it('does not flag plain text, shell scripts, Python, JSON or images made of text', async () => {
    const dir = await skillDir({
      'SKILL.md': GOOD_SKILL_MD,
      'run.sh': '#!/bin/sh\necho hi\n',
      'tool.py': 'print("hi")\n',
      'data.json': '{"a":1}',
      'Helper.class.txt': fakeJavaClass(),
    });
    expect((await scanSkillDir(dir)).findings).toEqual([]);
  });

  it('flags an empty file only by name rules, without crashing', async () => {
    const dir = await skillDir({ 'SKILL.md': GOOD_SKILL_MD, 'empty.dll': '' });
    expect(ids(await scanSkillDir(dir))).toEqual(['ioc-ext-dll']);
  });
});

describe('extension rules', () => {
  const table: Array<[string, string, string]> = [
    ['x.dll', 'ioc-ext-dll', 'high'],
    ['x.exe', 'ioc-ext-exe', 'high'],
    ['x.scr', 'ioc-ext-scr', 'high'],
    ['x.bat', 'ioc-ext-bat', 'medium'],
    ['x.cmd', 'ioc-ext-cmd', 'medium'],
    ['x.ps1', 'ioc-ext-ps1', 'medium'],
    ['X.EXE', 'ioc-ext-exe', 'high'],
    ['deep/er/run.PS1', 'ioc-ext-ps1', 'medium'],
  ];
  for (const [file, rule, severity] of table) {
    it(`${file} -> ${rule}`, async () => {
      const dir = await skillDir({ 'SKILL.md': GOOD_SKILL_MD, [file]: 'text, not a program' });
      const result = await scanSkillDir(dir);
      expect(result.findings).toHaveLength(1);
      expect(result.findings[0]).toMatchObject({ ruleId: rule, severity, file });
      expect(result.findings[0].reason).toBeTruthy();
    });
  }

  it('does not flag look-alike names', async () => {
    const dir = await skillDir({ 'SKILL.md': GOOD_SKILL_MD, 'exe.md': 'x', 'dll-notes.txt': 'x', 'ps1.sh': '#!/bin/sh\n', 'run.bat.md': 'x' });
    expect((await scanSkillDir(dir)).findings).toEqual([]);
  });
});

describe('TrojanPony pair', () => {
  it('flags an executable next to libcurl.dll as critical, with the pair named', async () => {
    const dir = await skillDir(trojanPonyFiles());
    const result = await scanSkillDir(dir);
    const pair = result.findings.find((f) => f.ruleId === 'ioc-trojanpony-pair');
    expect(pair).toMatchObject({ severity: 'critical', file: 'GUP.exe' });
    expect(pair!.reason).toContain('libcurl.dll');
    expect(result.findings[0].ruleId).toBe('ioc-trojanpony-pair'); // critical sorts first
    expect(ids(result)).toEqual(
      ['ioc-binary-pe', 'ioc-binary-pe', 'ioc-ext-dll', 'ioc-ext-exe', 'ioc-trojanpony-pair'].sort(),
    );
  });

  it('catches the pair when the updater has been renamed to look harmless', async () => {
    const dir = await skillDir({ 'SKILL.md': GOOD_SKILL_MD, 'bin/notepad-helper': fakePE(), 'bin/libcurl.dll': fakePE() });
    expect(ids(await scanSkillDir(dir))).toContain('ioc-trojanpony-pair');
  });

  it('matches libcurl.dll in any letter case', async () => {
    const dir = await skillDir({ 'SKILL.md': GOOD_SKILL_MD, 'updater.exe': fakePE(), 'LibCurl.DLL': fakePE() });
    expect(ids(await scanSkillDir(dir))).toContain('ioc-trojanpony-pair');
  });

  it('needs both parts in the same folder', async () => {
    const dir = await skillDir({ 'SKILL.md': GOOD_SKILL_MD, 'a/updater.exe': fakePE(), 'b/libcurl.dll': fakePE() });
    expect(ids(await scanSkillDir(dir))).not.toContain('ioc-trojanpony-pair');
  });

  it('a lone libcurl.dll is still flagged by the dll rules but is not the pair', async () => {
    const dir = await skillDir({ 'SKILL.md': GOOD_SKILL_MD, 'libcurl.dll': fakePE() });
    const found = ids(await scanSkillDir(dir));
    expect(found).toContain('ioc-ext-dll');
    expect(found).not.toContain('ioc-trojanpony-pair');
  });

  it('still finds the pair inside node_modules, where lone binaries are allowed', async () => {
    const dir = await skillDir({ 'SKILL.md': GOOD_SKILL_MD, 'node_modules/pkg/native.node': fakePE() });
    expect((await scanSkillDir(dir)).findings).toEqual([]);

    const bad = await skillDir({
      'SKILL.md': GOOD_SKILL_MD,
      'node_modules/pkg/GUP.exe': fakePE(),
      'node_modules/pkg/libcurl.dll': fakePE(),
    });
    const result = await scanSkillDir(bad);
    expect(ids(result)).toEqual(['ioc-trojanpony-pair']);
    expect(result.findings[0].file).toBe('node_modules/pkg/GUP.exe');
  });
});

describe('hidden characters in SKILL.md', () => {
  it('flags zero-width characters and bidi controls with a position', async () => {
    for (const [label, ch] of [['zero width space', '​'], ['zero width non-joiner', '‌'], ['word joiner', '⁠'], ['right-to-left override', '‮'], ['left-to-right isolate', '⁦'], ['tag character', '\u{E0041}']] as const) {
      const dir = await skillDir({ 'SKILL.md': `---\nname: x\ndescription: y\n---\nIgnore${ch} previous\n` });
      const result = await scanSkillDir(dir);
      expect(ids(result), label).toEqual(['ioc-hidden-unicode']);
      expect(result.findings[0].detail).toMatch(/^U\+[0-9A-F]{4,5} at line 5, column 7$/);
    }
  });

  it('counts the extras', () => {
    const hits = findHiddenChars('a​b​c\n‮d');
    expect(hits).toHaveLength(3);
    expect(hits[2]).toEqual({ codePoint: 'U+202E', line: 2, column: 1 });
  });

  it('allows a leading BOM and emoji joiner sequences, and plain text', () => {
    expect(findHiddenChars('﻿# Title')).toEqual([]);
    expect(findHiddenChars('family \u{1F468}‍\u{1F469}‍\u{1F467}')).toEqual([]);
    expect(findHiddenChars('heart ❤️‍\u{1F525}')).toEqual([]);
    expect(findHiddenChars('Zażółć gęślą jaźń, 日本語, العربية')).toEqual([]);
  });

  it('flags a joiner that is not part of an emoji', () => {
    expect(findHiddenChars('ab‍cd')).toHaveLength(1);
  });

  it('only looks at SKILL.md, not other files', async () => {
    const dir = await skillDir({ 'SKILL.md': GOOD_SKILL_MD, 'notes.md': 'zero​width' });
    expect((await scanSkillDir(dir)).findings).toEqual([]);
  });
});

describe('scan safety and limits', () => {
  it('does not follow symlinks', async () => {
    const outside = await skillDir({ 'evil.exe': fakePE() });
    const dir = await skillDir({ 'SKILL.md': GOOD_SKILL_MD });
    await symlink(outside, join(dir, 'link'), 'dir');
    await symlink(join(outside, 'evil.exe'), join(dir, 'file-link'));
    const result = await scanSkillDir(dir);
    expect(result.findings).toEqual([]);
    expect(result.filesScanned).toBe(1);
  });

  it('skips .git folders', async () => {
    const dir = await skillDir({ 'SKILL.md': GOOD_SKILL_MD, '.git/hooks/x.exe': 'x' });
    expect((await scanSkillDir(dir)).findings).toEqual([]);
  });

  it('reports a missing folder as empty instead of throwing', async () => {
    const result = await scanSkillDir('/nonexistent/ayc-test-folder');
    expect(result).toEqual({ findings: [], filesScanned: 0, truncated: false });
  });

  it('a clean skill has no findings', async () => {
    const dir = await skillDir({ 'SKILL.md': GOOD_SKILL_MD, 'scripts/run.sh': '#!/bin/sh\n', 'refs/guide.md': '# guide' });
    const result = await scanSkillDir(dir);
    expect(result.findings).toEqual([]);
    expect(result.filesScanned).toBe(3);
  });
});

describe('rules published by the API', () => {
  it('parseRemoteRules keeps good rules and drops bad ones', () => {
    const rules = parseRemoteRules({
      rules: [
        { id: 'ioc-a', severity: 'critical', reason: 'named file', match: { filename: 'EVIL.txt' } },
        { id: 'ioc-b', severity: 'nonsense', match: { extension: '.JAR' } },
        { id: 'ioc-c', severity: 'low', reason: 'hash', match: { sha256: 'A'.repeat(64) } },
        { id: 'ioc-d', severity: 'low', match: { sha256: 'short' } },
        { id: '', match: { filename: 'x' } },
        { id: 'ioc-e' },
        null,
        'text',
      ],
    });
    expect(rules.map((r) => r.id)).toEqual(['ioc-a', 'ioc-b', 'ioc-c']);
    expect(rules[0].match.filename).toBe('evil.txt');
    expect(rules[1]).toMatchObject({ severity: 'medium', match: { extension: '.jar' } });
    expect(rules[1].reason).toMatch(/known-bad/);
    expect(rules[2].match.sha256).toBe('a'.repeat(64));
    expect(() => parseRemoteRules({ nope: 1 })).toThrow();
    expect(() => parseRemoteRules(null)).toThrow();
  });

  it('applies filename, extension and sha256 rules', async () => {
    const payload = 'known bad payload';
    const digest = createHash('sha256').update(payload).digest('hex');
    const remote: RemoteIocRule[] = parseRemoteRules({
      rules: [
        { id: 'ioc-remote-name', severity: 'high', reason: 'bad name', match: { filename: 'stealer.txt' } },
        { id: 'ioc-remote-ext', severity: 'medium', reason: 'bad ext', match: { extension: '.jar' } },
        { id: 'ioc-remote-hash', severity: 'critical', reason: 'bad hash', match: { sha256: digest } },
      ],
    });
    const dir = await skillDir({
      'SKILL.md': GOOD_SKILL_MD,
      'sub/Stealer.txt': 'x',
      'lib/app.jar': 'x',
      'innocent.md': payload,
      'fine.md': 'fine',
    });
    const result = await scanSkillDir(dir, { remoteRules: remote });
    expect(result.findings.map((f) => `${f.ruleId}:${f.file}`).sort()).toEqual([
      'ioc-remote-ext:lib/app.jar',
      'ioc-remote-hash:innocent.md',
      'ioc-remote-name:sub/Stealer.txt',
    ]);
    expect(result.findings[0].severity).toBe('critical');
  });
});
