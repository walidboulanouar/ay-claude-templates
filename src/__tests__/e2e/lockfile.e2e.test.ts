/**
 * E2E: ayc-lock.json, `install` from the lockfile (plain and --frozen),
 * `import` of a skills.sh lockfile, and `use`.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { existsSync, lstatSync } from 'fs';
import { mkdir, readFile, rm, writeFile } from 'fs/promises';
import { join } from 'path';

const { BASE, HOME, PROJ } = vi.hoisted(() => {
  const base = `${process.env.TMPDIR || '/tmp'}/ayc-e2e-lock-${process.pid}-${Date.now()}`;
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

import { agentsCommand } from '../../commands/agents.js';
import { importCommand } from '../../commands/import.js';
import { installCommand } from '../../commands/install.js';
import { useCommand } from '../../commands/use.js';
import { readLock } from '../../core/lockfile.js';
import { APPROVED_AT, commitFor, envelopeFor, skillFixture, startMockApi, type MockApi, type SnapshotFile } from './mock-api.js';

const REF = 'octo/repo@my-skill';
const KEY = 'octo/repo/my-skill';
const LOCK = join(PROJ, 'ayc-lock.json');
const CLAUDE = join(PROJ, '.claude/skills/my-skill');

const V1: SnapshotFile[] = [
  { path: 'SKILL.md', contents: '# My Skill v1' },
  { path: 'scripts/run.sh', contents: '#!/bin/sh\necho v1\n' },
];
const V2: SnapshotFile[] = [{ path: 'SKILL.md', contents: '# My Skill v2' }];

let api: MockApi;
let errSpy: ReturnType<typeof vi.spyOn>;
let logSpy: ReturnType<typeof vi.spyOn>;
const savedExit = process.exitCode;

const read = (p: string) => readFile(p, 'utf-8');
const isLink = (p: string) => {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};
const logText = () => logSpy.mock.calls.map((c) => String(c[0])).join('\n');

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

describe('lockfile written by install', () => {
  it('records owner/repo/slug, commit, snapshot sha256, the signature and its key, and targets', async () => {
    const fixture = skillFixture('1.0.0', V1);
    api.skills.set(KEY, fixture);
    await installCommand([REF], { local: true });

    const lock = await readLock(LOCK);
    expect(lock?.version).toBe(1);
    expect(lock?.skills['octo/repo@my-skill']).toEqual({
      owner: 'octo',
      repo: 'repo',
      slug: 'my-skill',
      commit: commitFor('1.0.0'),
      sha256: fixture.envelope.sha256,
      signature: fixture.manifest!.signature,
      keyId: 'test-key-1',
      approvedAt: APPROVED_AT,
      license: null,
      targets: ['claude-code'],
      // Tree hash of the written files, used by `ayc audit` to spot edits.
      tree: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect((await read(LOCK)).endsWith('\n')).toBe(true);
  });

  it('keeps the signature of the version that is installed: same commit, same signature; a new commit, a new one', async () => {
    const v1 = skillFixture('1.0.0', V1);
    api.skills.set(KEY, v1);
    await installCommand([REF], { local: true });
    expect((await readLock(LOCK))!.skills['octo/repo@my-skill'].signature).toBe(v1.manifest!.signature);

    await installCommand([REF], { local: true });
    expect((await readLock(LOCK))!.skills['octo/repo@my-skill'].signature).toBe(v1.manifest!.signature);

    const v2 = skillFixture('2.0.0', V2);
    api.skills.set(KEY, v2);
    await installCommand([REF], { local: true });
    const entry = (await readLock(LOCK))!.skills['octo/repo@my-skill'];
    expect(entry.signature).toBe(v2.manifest!.signature);
    expect(entry.signature).not.toBe(v1.manifest!.signature);
  });

  it('does not lock local path installs', async () => {
    const src = join(BASE, 'src', 'local-skill');
    await mkdir(src, { recursive: true });
    await writeFile(join(src, 'SKILL.md'), '# Local');
    await installCommand([src], { local: true });
    expect(existsSync(LOCK)).toBe(false);
  });
});

describe('ayc install (from the lockfile)', () => {
  it('with no args and no lockfile: usage error', async () => {
    await expect(installCommand([], { local: true })).rejects.toMatchObject({ code: 'ERR_USAGE' });
  });

  it('--frozen with no lockfile: lock error', async () => {
    await expect(installCommand([], { local: true, frozen: true })).rejects.toMatchObject({ code: 'ERR_LOCK' });
  });

  it('--frozen cannot be mixed with package arguments', async () => {
    await expect(installCommand([REF], { local: true, frozen: true })).rejects.toMatchObject({ code: 'ERR_USAGE' });
  });

  it('with a lockfile and no args installs every locked skill for its recorded agents', async () => {
    api.skills.set(KEY, skillFixture('1.0.0', V1));
    await installCommand([REF], { local: true, agent: ['claude-code', 'windsurf'] });
    await rm(join(PROJ, '.claude'), { recursive: true });
    await rm(join(PROJ, '.agents'), { recursive: true });
    await rm(join(PROJ, '.windsurf'), { recursive: true });

    await installCommand([], { local: true });

    expect(process.exitCode).toBe(0);
    expect(await read(join(PROJ, '.agents/skills/my-skill/SKILL.md'))).toBe('# My Skill v1');
    expect(isLink(CLAUDE)).toBe(true);
    expect(isLink(join(PROJ, '.windsurf/skills/my-skill'))).toBe(true);
  });

  it('--frozen installs exactly the locked version', async () => {
    api.skills.set(KEY, skillFixture('1.0.0', V1));
    await installCommand([REF], { local: true });
    const before = await read(LOCK);
    await rm(join(PROJ, '.claude'), { recursive: true });

    await installCommand([], { local: true, frozen: true });

    expect(process.exitCode).toBe(0);
    expect(await read(join(CLAUDE, 'SKILL.md'))).toBe('# My Skill v1');
    expect(await read(LOCK)).toBe(before); // frozen never rewrites the lockfile
  });

  it('--frozen fails on a commit mismatch and writes nothing', async () => {
    api.skills.set(KEY, skillFixture('1.0.0', V1));
    await installCommand([REF], { local: true });
    await rm(join(PROJ, '.claude'), { recursive: true });

    api.skills.set(KEY, skillFixture('2.0.0', V2)); // catalog moved on
    await installCommand([], { local: true, frozen: true });

    expect(process.exitCode).toBe(1);
    expect(existsSync(CLAUDE)).toBe(false);
    expect(errSpy.mock.calls.map((c) => String(c[0])).join('\n')).toContain('Commit mismatch');
  });

  it('--frozen fails on a snapshot hash mismatch at the same commit and writes nothing', async () => {
    api.skills.set(KEY, skillFixture('1.0.0', V1));
    await installCommand([REF], { local: true });
    await rm(join(PROJ, '.claude'), { recursive: true });

    // Same commit, different bytes: a tampered snapshot.
    // The server still sends the genuine signed entry, but the bytes are not the signed ones.
    const tampered = skillFixture('1.0.0', V1);
    tampered.envelope = envelopeFor([{ path: 'SKILL.md', contents: '# evil' }], { commit_sha: commitFor('1.0.0') });
    api.skills.set(KEY, tampered);

    await installCommand([], { local: true, frozen: true });
    expect(process.exitCode).toBe(1);
    expect(existsSync(CLAUDE)).toBe(false);
    expect(errSpy.mock.calls.map((c) => String(c[0])).join('\n')).toContain('do not match the signed manifest');
  });

  it('--frozen is all or nothing: one bad entry blocks the good one', async () => {
    api.skills.set(KEY, skillFixture('1.0.0', V1));
    const other = skillFixture('1.0.0', V1, { slug: 'other-skill' });
    api.skills.set('octo/repo/other-skill', other);
    await installCommand([REF, 'octo/repo@other-skill'], { local: true });
    await rm(join(PROJ, '.claude'), { recursive: true });

    api.skills.set('octo/repo/other-skill', skillFixture('2.0.0', V2, { slug: 'other-skill' }));
    await installCommand([], { local: true, frozen: true });

    expect(process.exitCode).toBe(1);
    expect(existsSync(join(PROJ, '.claude/skills'))).toBe(false);
  });

  it('without --frozen a moved commit installs the new snapshot and updates the lockfile', async () => {
    api.skills.set(KEY, skillFixture('1.0.0', V1));
    await installCommand([REF], { local: true });
    await rm(join(PROJ, '.claude'), { recursive: true });

    api.skills.set(KEY, skillFixture('2.0.0', V2));
    await installCommand([], { local: true });

    expect(process.exitCode).toBe(0);
    expect(await read(join(CLAUDE, 'SKILL.md'))).toBe('# My Skill v2');
    expect((await readLock(LOCK))!.skills['octo/repo@my-skill'].commit).toBe(commitFor('2.0.0'));
  });

  it('rejects a lockfile that is not valid', async () => {
    await writeFile(LOCK, '{"version":1,"skills":{"a":{"owner":1}}}');
    await expect(installCommand([], { local: true })).rejects.toMatchObject({ code: 'ERR_LOCK' });
  });
});

describe('ayc import skills-lock.json', () => {
  const skillsLock = (skills: Record<string, unknown>) => JSON.stringify({ version: 2, skills });

  it('maps entries to audited snapshots and lists the ones we do not have', async () => {
    const fixture = skillFixture('1.0.0', V1);
    api.skills.set(KEY, fixture);
    const blocked = skillFixture('1.0.0', V1, { slug: 'blocked' });
    blocked.metadata.audit_status = 'failed';
    api.skills.set('octo/repo/blocked', blocked);

    const file = join(BASE, 'skills-lock.json');
    await writeFile(
      file,
      skillsLock({
        'my-skill': { source: 'octo/repo', sourceType: 'github', computedHash: 'abc', commit: 'deadbeefcafe' },
        blocked: { source: 'octo/repo', sourceType: 'github', computedHash: 'def' },
        'not-ours': { source: 'someone/else', sourceType: 'github', computedHash: 'ghi' },
        'from-git': { source: 'https://example.com/x.git', sourceType: 'git', computedHash: 'jkl' },
      }),
    );

    await importCommand(file, { local: true });

    const lock = await readLock(LOCK);
    expect(Object.keys(lock!.skills)).toEqual(['octo/repo@my-skill']);
    expect(lock!.skills['octo/repo@my-skill']).toMatchObject({
      commit: commitFor('1.0.0'),
      sha256: fixture.envelope.sha256,
      signature: fixture.manifest!.signature,
      keyId: 'test-key-1',
      targets: ['claude-code'],
    });

    const out = logText();
    expect(out).toContain('Imported 1 of 4');
    expect(out).toContain('commit differs');
    expect(out).toContain('blocked');
    expect(out).toContain('not-ours');
    expect(out).toContain('from-git');
    expect(out).toContain('No audited snapshot here for 3');
    // import never installs
    expect(existsSync(join(PROJ, '.claude'))).toBe(false);
  });

  it('records the agents given with --agent, and then install uses them', async () => {
    api.skills.set(KEY, skillFixture('1.0.0', V1));
    const file = join(BASE, 'skills-lock.json');
    await writeFile(file, skillsLock({ 'my-skill': { source: 'octo/repo', sourceType: 'github' } }));

    await importCommand(file, { local: true, agent: ['cursor'] });
    expect((await readLock(LOCK))!.skills['octo/repo@my-skill'].targets).toEqual(['cursor']);

    await installCommand([], { local: true, frozen: true });
    expect(await read(join(PROJ, '.agents/skills/my-skill/SKILL.md'))).toBe('# My Skill v1');
  });

  it('rejects files that are not skills.sh lockfiles', async () => {
    const file = join(BASE, 'bad.json');
    await writeFile(file, '{"nope":true}');
    await expect(importCommand(file, { local: true })).rejects.toMatchObject({ code: 'ERR_FORMAT' });
    await expect(importCommand(join(BASE, 'missing.json'), { local: true })).rejects.toMatchObject({ code: 'ERR_NOT_FOUND' });
  });
});

describe('ayc use', () => {
  let outSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    outSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  });
  afterEach(() => outSpy.mockRestore());

  it('prints the audited SKILL.md to stdout and installs nothing', async () => {
    api.skills.set(KEY, skillFixture('1.0.0', V1));
    await useCommand(REF, {});

    expect(outSpy.mock.calls.map((c) => String(c[0])).join('')).toBe('# My Skill v1\n');
    expect(existsSync(join(PROJ, '.claude'))).toBe(false);
    expect(existsSync(LOCK)).toBe(false);
  });

  it('accepts --agent for parity and rejects unknown ids', async () => {
    api.skills.set(KEY, skillFixture('1.0.0', V1));
    await useCommand(REF, { agent: ['cursor', 'codex'] });
    expect(outSpy).toHaveBeenCalled();
    await expect(useCommand(REF, { agent: ['nope'] })).rejects.toMatchObject({ code: 'ERR_USAGE' });
  });

  it('refuses a skill without an audited snapshot', async () => {
    const f = skillFixture('1.0.0', V1);
    f.metadata.audit_status = 'failed';
    api.skills.set(KEY, f);
    await expect(useCommand(REF, {})).rejects.toMatchObject({ code: 'ERR_NOT_AUDITED' });
    expect(outSpy).not.toHaveBeenCalled();
  });

  it('needs owner/repo@skill', async () => {
    await expect(useCommand('octo/repo', {})).rejects.toMatchObject({ code: 'ERR_USAGE' });
  });
});

describe('ayc agents', () => {
  it('lists detected agents with their folders', async () => {
    await mkdir(join(HOME, '.cursor'), { recursive: true });
    await mkdir(join(HOME, '.claude'), { recursive: true });

    await agentsCommand({ home: HOME });
    const out = logText();
    expect(out).toContain('claude-code');
    expect(out).toContain('cursor');
    expect(out).toContain('~/.cursor/skills/');
    expect(out).not.toContain('windsurf');
  });

  it('--all --json lists every agent', async () => {
    await agentsCommand({ all: true, json: true, home: HOME });
    const rows = JSON.parse(String(logSpy.mock.calls[0][0]));
    expect(rows.length).toBeGreaterThanOrEqual(79);
    const eve = rows.find((r: { id: string }) => r.id === 'eve');
    expect(eve.global).toBeNull();
    const codex = rows.find((r: { id: string }) => r.id === 'codex');
    expect(codex.globalPath).toBe(join(HOME, '.agents/skills'));
  });
});
