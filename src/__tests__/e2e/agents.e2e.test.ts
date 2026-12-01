/**
 * E2E: install into several agents at once. One real copy in the canonical
 * folder, symlinks (or copies) everywhere else, hash-verified, and removed or
 * rolled back together. Real files in a temp "home" and "project", real HTTP
 * against the in-test mock API.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { existsSync, lstatSync, realpathSync } from 'fs';
import { mkdir, readFile, readdir, rm, writeFile } from 'fs/promises';
import { join } from 'path';

const { BASE, HOME, PROJ } = vi.hoisted(() => {
  const base = `${process.env.TMPDIR || '/tmp'}/ayc-e2e-agents-${process.pid}-${Date.now()}`;
  return { BASE: base, HOME: `${base}/home`, PROJ: `${base}/proj` };
});

vi.mock('../../core/auth.js', () => ({
  SecureTokenStorage: { getToken: vi.fn().mockResolvedValue(null) },
}));

vi.mock('../../utils/paths.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../utils/paths.js')>();
  return {
    ...actual,
    detectScope: vi.fn(() => 'local' as const),
    getClaudePaths: vi.fn(() => ({ global: `${HOME}/.claude`, local: `${PROJ}/.claude`, config: `${HOME}/.claude/settings.json` })),
    getInstallDir: vi.fn((scope: 'local' | 'global') => (scope === 'global' ? `${HOME}/.claude` : `${PROJ}/.claude`)),
  };
});

// Pass-through wrapper so a test can make symlink() fail or misbehave once.
vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs/promises')>();
  return { ...actual, symlink: vi.fn(actual.symlink), __actualSymlink: actual.symlink };
});

import * as fsp from 'fs/promises';

const realSymlink = (fsp as unknown as { __actualSymlink: typeof fsp.symlink }).__actualSymlink;
import { installCommand } from '../../commands/install.js';
import { rollbackCommand } from '../../commands/rollback.js';
import { uninstallCommand } from '../../commands/uninstall.js';
import { getInstalledPackages } from '../../core/registry.js';
import { readLock } from '../../core/lockfile.js';
import { skillFixture, startMockApi, type MockApi, type SnapshotFile } from './mock-api.js';

const REF = 'octo/repo@my-skill';
const KEY = 'octo/repo/my-skill';

const V1: SnapshotFile[] = [
  { path: 'SKILL.md', contents: '# My Skill v1' },
  { path: 'scripts/run.sh', contents: '#!/bin/sh\necho v1\n' },
];
const V2: SnapshotFile[] = [
  { path: 'SKILL.md', contents: '# My Skill v2' },
  { path: 'extra.md', contents: 'new in v2' },
];

const CANON = join(PROJ, '.agents/skills/my-skill');
const CLAUDE = join(PROJ, '.claude/skills/my-skill');
const WINDSURF = join(PROJ, '.windsurf/skills/my-skill');

let api: MockApi;
let errSpy: ReturnType<typeof vi.spyOn>;
let logSpy: ReturnType<typeof vi.spyOn>;
const savedExit = process.exitCode;

const isLink = (p: string) => {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};
const read = (p: string) => readFile(p, 'utf-8');

beforeAll(async () => {
  process.env.AYC_NO_PROMPT = '1';
  api = await startMockApi();
  process.env.AY_CLAUDE_API_URL = api.url;
});
afterAll(async () => {
  delete process.env.AY_CLAUDE_API_URL;
  delete process.env.AYC_NO_PROMPT;
  await api.close();
});
beforeEach(async () => {
  process.exitCode = 0;
  api.reset();
  vi.mocked(fsp.symlink).mockClear();
  await mkdir(HOME, { recursive: true });
  await mkdir(PROJ, { recursive: true });
  errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(async () => {
  process.exitCode = savedExit ?? 0;
  errSpy.mockRestore();
  logSpy.mockRestore();
  await rm(BASE, { recursive: true, force: true });
});

describe('default target (no flag, non-interactive)', () => {
  it('installs to Claude Code only, exactly like before', async () => {
    api.skills.set(KEY, skillFixture('1.0.0', V1));
    await installCommand([REF], { local: true });

    expect(process.exitCode).toBe(0);
    expect(await read(join(CLAUDE, 'SKILL.md'))).toBe('# My Skill v1');
    expect(isLink(CLAUDE)).toBe(false);
    expect(existsSync(join(PROJ, '.agents'))).toBe(false);

    const [pkg] = await getInstalledPackages('local');
    expect(pkg.path).toBe(CLAUDE);
    expect(pkg.targets).toEqual([{ path: CLAUDE, agents: ['claude-code'], method: 'primary' }]);
  });
});

describe('--agent', () => {
  it('agents that share .agents/skills get one real copy and no links', async () => {
    api.skills.set(KEY, skillFixture('1.0.0', V1));
    await installCommand([REF], { local: true, agent: ['cursor', 'codex'] });

    expect(process.exitCode).toBe(0);
    expect(isLink(CANON)).toBe(false);
    expect(await read(join(CANON, 'SKILL.md'))).toBe('# My Skill v1');
    // (registry.json lives in .claude/, so check the skills folder, not .claude)
    expect(existsSync(join(PROJ, '.claude/skills'))).toBe(false);
    const [pkg] = await getInstalledPackages('local');
    expect(pkg.targets).toEqual([{ path: CANON, agents: ['cursor', 'codex'], method: 'primary' }]);
  });

  it('claude-code + windsurf + cursor: one real copy, symlinks into the other folders', async () => {
    api.skills.set(KEY, skillFixture('1.0.0', V1));
    await installCommand([REF], { local: true, agent: ['claude-code', 'windsurf', 'cursor'] });

    expect(process.exitCode).toBe(0);
    expect(isLink(CANON)).toBe(false);
    expect(isLink(CLAUDE)).toBe(true);
    expect(isLink(WINDSURF)).toBe(true);
    expect(realpathSync(CLAUDE)).toBe(realpathSync(CANON));
    expect(realpathSync(WINDSURF)).toBe(realpathSync(CANON));
    expect(await read(join(CLAUDE, 'scripts/run.sh'))).toBe('#!/bin/sh\necho v1\n');
    expect(await read(join(WINDSURF, 'SKILL.md'))).toBe('# My Skill v1');

    const [pkg] = await getInstalledPackages('local');
    expect(pkg.path).toBe(CANON);
    expect(pkg.targets?.map((t) => t.method).sort()).toEqual(['primary', 'symlink', 'symlink']);

    const lock = await readLock(join(PROJ, 'ayc-lock.json'));
    expect(lock?.skills['octo/repo@my-skill'].targets).toEqual(['claude-code', 'windsurf', 'cursor']);
  });

  it('accepts comma separated ids and rejects unknown ids before writing anything', async () => {
    api.skills.set(KEY, skillFixture('1.0.0', V1));
    await expect(installCommand([REF], { local: true, agent: ['cursor,nope'] })).rejects.toMatchObject({
      code: 'ERR_USAGE',
    });
    expect(existsSync(join(PROJ, '.agents'))).toBe(false);
    expect(api.requests).toEqual([]);
  });

  it('--all-agents writes every distinct project folder and verifies each', async () => {
    api.skills.set(KEY, skillFixture('1.0.0', V1));
    await installCommand([REF], { local: true, allAgents: true });

    expect(process.exitCode).toBe(0);
    for (const dir of ['.agents/skills', '.claude/skills', '.windsurf/skills', '.kiro/skills', '.goose/skills', 'skills', 'agent/skills']) {
      expect(await read(join(PROJ, dir, 'my-skill', 'SKILL.md'))).toBe('# My Skill v1');
    }
    expect(isLink(CANON)).toBe(false);
  });

  it('project-only agents are skipped for --global, and fail clearly when nothing is left', async () => {
    api.skills.set(KEY, skillFixture('1.0.0', V1));

    await installCommand([REF], { global: true, agent: ['codex', 'eve'] });
    expect(await read(join(HOME, '.agents/skills/my-skill/SKILL.md'))).toBe('# My Skill v1');
    expect(existsSync(join(PROJ, 'agent'))).toBe(false);
    expect(existsSync(join(HOME, '.ayc/lock.json'))).toBe(true);

    await expect(installCommand([REF], { global: true, agent: ['eve'] })).rejects.toMatchObject({ code: 'ERR_USAGE' });
  });
});

describe('symlink fallback and verification', () => {
  it('falls back to a copy when symlinks fail, and the copy is verified', async () => {
    vi.mocked(fsp.symlink).mockRejectedValue(Object.assign(new Error('EPERM'), { code: 'EPERM' }));
    try {
      api.skills.set(KEY, skillFixture('1.0.0', V1));
      await installCommand([REF], { local: true, agent: ['claude-code', 'windsurf'] });

      expect(process.exitCode).toBe(0);
      expect(isLink(CLAUDE)).toBe(false);
      expect(await read(join(CLAUDE, 'SKILL.md'))).toBe('# My Skill v1');
      expect(await read(join(WINDSURF, 'SKILL.md'))).toBe('# My Skill v1');
      const [pkg] = await getInstalledPackages('local');
      expect(pkg.targets?.map((t) => t.method).sort()).toEqual(['copy', 'copy', 'primary']);
    } finally {
      vi.mocked(fsp.symlink).mockReset();
      vi.mocked(fsp.symlink).mockImplementation(realSymlink as never);
    }
  });

  it('a target that fails hash verification aborts the install and removes every target', async () => {
    const wrong = join(BASE, 'wrong-target');
    await mkdir(wrong, { recursive: true });
    await writeFile(join(wrong, 'SKILL.md'), 'not the snapshot');
    vi.mocked(fsp.symlink).mockImplementationOnce(((_target: string, path: string, type?: string) =>
      realSymlink(wrong, path, type as never)) as never);
    try {
      api.skills.set(KEY, skillFixture('1.0.0', V1));
      await installCommand([REF], { local: true, agent: ['claude-code', 'windsurf'] });

      expect(process.exitCode).toBe(1);
      expect(existsSync(CANON)).toBe(false);
      expect(isLink(CLAUDE) || existsSync(CLAUDE)).toBe(false);
      expect(isLink(WINDSURF) || existsSync(WINDSURF)).toBe(false);
      expect(await getInstalledPackages('local')).toEqual([]);
      expect(existsSync(join(PROJ, 'ayc-lock.json'))).toBe(false);
      const leftovers = existsSync(join(PROJ, '.agents/skills')) ? await readdir(join(PROJ, '.agents/skills')) : [];
      expect(leftovers).toEqual([]);
    } finally {
      vi.mocked(fsp.symlink).mockReset();
      vi.mocked(fsp.symlink).mockImplementation(realSymlink as never);
    }
  });

  it('a failed upgrade restores the previous version in every target', async () => {
    api.skills.set(KEY, skillFixture('1.0.0', V1));
    await installCommand([REF], { local: true, agent: ['claude-code', 'windsurf'] });
    expect(process.exitCode).toBe(0);

    const wrong = join(BASE, 'wrong-target');
    await mkdir(wrong, { recursive: true });
    vi.mocked(fsp.symlink).mockImplementationOnce(((_t: string, path: string, type?: string) =>
      realSymlink(wrong, path, type as never)) as never);
    try {
      api.skills.set(KEY, skillFixture('2.0.0', V2));
      await installCommand([REF], { local: true, agent: ['claude-code', 'windsurf'] });

      expect(process.exitCode).toBe(1);
      expect(await read(join(CANON, 'SKILL.md'))).toBe('# My Skill v1');
      expect(await read(join(CLAUDE, 'SKILL.md'))).toBe('# My Skill v1');
      expect(await read(join(WINDSURF, 'SKILL.md'))).toBe('# My Skill v1');
      expect(isLink(CLAUDE)).toBe(true);
      expect((await getInstalledPackages('local'))[0].version).toBe('1.0.0');
    } finally {
      vi.mocked(fsp.symlink).mockReset();
      vi.mocked(fsp.symlink).mockImplementation(realSymlink as never);
    }
  });
});

describe('uninstall and rollback touch every target', () => {
  it('uninstall removes the real copy, every link, backups, registry and lock entry', async () => {
    api.skills.set(KEY, skillFixture('1.0.0', V1));
    await installCommand([REF], { local: true, agent: ['claude-code', 'windsurf'] });
    api.skills.set(KEY, skillFixture('2.0.0', V2));
    await installCommand([REF], { local: true, agent: ['claude-code', 'windsurf'] });

    await uninstallCommand('my-skill', { local: true });

    for (const dir of ['.agents/skills', '.claude/skills', '.windsurf/skills']) {
      expect(await readdir(join(PROJ, dir))).toEqual([]);
    }
    expect(isLink(CLAUDE)).toBe(false);
    expect(await getInstalledPackages('local')).toEqual([]);
    expect((await readLock(join(PROJ, 'ayc-lock.json')))?.skills).toEqual({});
  });

  it('rollback restores the previous version and every symlinked target follows', async () => {
    api.skills.set(KEY, skillFixture('1.0.0', V1));
    await installCommand([REF], { local: true, agent: ['claude-code', 'windsurf'] });
    api.skills.set(KEY, skillFixture('2.0.0', V2));
    await installCommand([REF], { local: true, agent: ['claude-code', 'windsurf'] });
    expect(await read(join(WINDSURF, 'SKILL.md'))).toBe('# My Skill v2');

    await rollbackCommand('my-skill', { local: true });

    expect(await read(join(CANON, 'SKILL.md'))).toBe('# My Skill v1');
    expect(await read(join(CLAUDE, 'SKILL.md'))).toBe('# My Skill v1');
    expect(await read(join(WINDSURF, 'SKILL.md'))).toBe('# My Skill v1');
    const [pkg] = await getInstalledPackages('local');
    expect(pkg.version).toBe('1.0.0');
    expect(pkg.targets).toHaveLength(3);
  });

  it('rollback also refreshes targets that hold their own copy', async () => {
    vi.mocked(fsp.symlink).mockRejectedValue(Object.assign(new Error('EPERM'), { code: 'EPERM' }));
    try {
      api.skills.set(KEY, skillFixture('1.0.0', V1));
      await installCommand([REF], { local: true, agent: ['claude-code', 'windsurf'] });
      api.skills.set(KEY, skillFixture('2.0.0', V2));
      await installCommand([REF], { local: true, agent: ['claude-code', 'windsurf'] });
      expect(await read(join(CLAUDE, 'SKILL.md'))).toBe('# My Skill v2');

      await rollbackCommand('my-skill', { local: true });

      expect(await read(join(CLAUDE, 'SKILL.md'))).toBe('# My Skill v1');
      expect(await read(join(WINDSURF, 'SKILL.md'))).toBe('# My Skill v1');
      expect(existsSync(join(CLAUDE, 'extra.md'))).toBe(false);
    } finally {
      vi.mocked(fsp.symlink).mockReset();
      vi.mocked(fsp.symlink).mockImplementation(realSymlink as never);
    }
  });

  it('a Claude-only reinstall replaces our own symlink instead of refusing it', async () => {
    api.skills.set(KEY, skillFixture('1.0.0', V1));
    await installCommand([REF], { local: true, agent: ['claude-code', 'windsurf'] });
    expect(isLink(CLAUDE)).toBe(true);

    await installCommand([REF], { local: true });

    expect(process.exitCode).toBe(0);
    expect(isLink(CLAUDE)).toBe(false);
    expect(await read(join(CLAUDE, 'SKILL.md'))).toBe('# My Skill v1');
  });
});

describe('ay add owner/repo (no @skill)', () => {
  it('lists the installable skills in the repo and installs nothing', async () => {
    api.skills.set(KEY, skillFixture('1.0.0', V1));
    const other = skillFixture('1.0.0', V1);
    other.metadata.slug = 'other-skill';
    api.skills.set('octo/repo/other-skill', other);
    const unaudited = skillFixture('1.0.0', V1);
    unaudited.metadata.slug = 'blocked';
    unaudited.metadata.audit_status = 'failed';
    api.skills.set('octo/repo/blocked', unaudited);

    await installCommand(['octo/repo'], { local: true });

    const out = logSpy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(out).toContain('ayc add octo/repo@my-skill');
    expect(out).toContain('ayc add octo/repo@other-skill');
    expect(out).not.toContain('octo/repo@blocked');
    expect(out).toContain('1 more skill');
    expect(existsSync(join(PROJ, '.claude'))).toBe(false);
    expect(existsSync(join(PROJ, '.agents'))).toBe(false);
  });
});

describe('local path install with agents', () => {
  it('links a local skill into the chosen agents', async () => {
    const src = join(BASE, 'src', 'local-skill');
    await mkdir(src, { recursive: true });
    await writeFile(join(src, 'SKILL.md'), '# Local');

    await installCommand([src], { local: true, agent: ['claude-code', 'windsurf'] });

    expect(process.exitCode).toBe(0);
    expect(await read(join(PROJ, '.agents/skills/local-skill/SKILL.md'))).toBe('# Local');
    expect(isLink(join(PROJ, '.claude/skills/local-skill'))).toBe(true);
    expect(isLink(join(PROJ, '.windsurf/skills/local-skill'))).toBe(true);
  });
});
