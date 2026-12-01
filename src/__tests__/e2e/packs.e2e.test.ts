/**
 * E2E: `ayclaude add <pack link>`. A pack names skills and the commit each is
 * pinned to; every item goes through the normal install path, so the usual
 * checks (audit status, snapshot SHA-256, commit pin) still run per item.
 * Real files in a temp project, real HTTP against the in-test mock API.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { existsSync } from 'fs';
import { mkdir, readFile, rm } from 'fs/promises';
import { join } from 'path';

const { BASE, HOME, PROJ } = vi.hoisted(() => {
  const base = `${process.env.TMPDIR || '/tmp'}/ayc-e2e-packs-${process.pid}-${Date.now()}`;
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

import { installCommand } from '../../commands/install.js';
import { readLock } from '../../core/lockfile.js';
import { envelopeFor, skillFixture, startMockApi, type MockApi, type SkillFixture, type SnapshotFile } from './mock-api.js';

const C_ALPHA = 'a1'.repeat(20);
const C_BETA = 'b2'.repeat(20);
const PACK_ID = 'abcd2345';
const LINK = `https://www.ayclaude.com/p/${PACK_ID}`;

let api: MockApi;
let errSpy: ReturnType<typeof vi.spyOn>;
let logSpy: ReturnType<typeof vi.spyOn>;
const savedExit = process.exitCode;

/** A skill the mock catalog serves at `commit`. */
function served(slug: string, commit: string, files: SnapshotFile[] = [{ path: 'SKILL.md', contents: `# ${slug}` }]): SkillFixture {
  const base = skillFixture('1.0.0', files);
  return {
    metadata: { ...base.metadata, slug, name: slug, version: commit.slice(0, 7), commit_sha: commit },
    envelope: envelopeFor(files, { commit_sha: commit }),
  };
}

const item = (slug: string, commit: string, extra: Record<string, unknown> = {}) => ({
  ref: `octo/repo@${slug}`,
  name: slug,
  commit_sha: commit,
  state: 'ok',
  installable: true,
  ...extra,
});

const pack = (items: unknown[]) => ({ id: PACK_ID, title: 'Starter pack', author: { id: 'u1', name: 'Alice' }, items, installable: true });

const errText = () => errSpy.mock.calls.map((c) => String(c[0])).join('\n');
const downloads = () => api.requests.filter((r) => r.endsWith('/download'));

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
  api.skills.set('octo/repo/alpha', served('alpha', C_ALPHA));
  api.skills.set('octo/repo/beta', served('beta', C_BETA));
});
afterEach(async () => {
  process.exitCode = savedExit ?? 0;
  errSpy.mockRestore();
  logSpy.mockRestore();
  await rm(BASE, { recursive: true, force: true });
});

describe('ayclaude add <pack link>', () => {
  it('installs every pinned skill through the normal path, and locks each at its pinned commit', async () => {
    api.packs.set(PACK_ID, pack([item('alpha', C_ALPHA), item('beta', C_BETA)]));

    await installCommand([LINK], { local: true });

    expect(process.exitCode).toBe(0);
    expect(await readFile(join(PROJ, '.claude/skills/alpha/SKILL.md'), 'utf-8')).toBe('# alpha');
    expect(await readFile(join(PROJ, '.claude/skills/beta/SKILL.md'), 'utf-8')).toBe('# beta');
    const lock = await readLock(join(PROJ, 'ayc-lock.json'));
    expect(lock?.skills['octo/repo@alpha']).toMatchObject({ commit: C_ALPHA, targets: ['claude-code'] });
    expect(lock?.skills['octo/repo@beta']).toMatchObject({ commit: C_BETA });
    // The metadata and the download were fetched for each item: the same calls `add owner/repo@skill` makes.
    expect(downloads()).toEqual(['GET /api/skills/octo/repo/alpha/download', 'GET /api/skills/octo/repo/beta/download']);
    expect(api.requests).toContain(`GET /api/packs/${PACK_ID}`);
  });

  it('accepts the short form p/<id>, and a link with a trailing slash', async () => {
    api.packs.set(PACK_ID, pack([item('alpha', C_ALPHA)]));
    await installCommand([`p/${PACK_ID}`], { local: true });
    expect(existsSync(join(PROJ, '.claude/skills/alpha/SKILL.md'))).toBe(true);
    await rm(join(PROJ, '.claude'), { recursive: true, force: true });
    await installCommand([`${LINK}/`], { local: true });
    expect(existsSync(join(PROJ, '.claude/skills/alpha/SKILL.md'))).toBe(true);
    expect(process.exitCode).toBe(0);
  });

  it('asks the configured API, never the host in the link', async () => {
    api.packs.set(PACK_ID, pack([item('alpha', C_ALPHA)]));
    await installCommand([LINK], { local: true });
    // The mock is at 127.0.0.1; the link names www.ayclaude.com. Only the mock was contacted.
    expect(api.requests[0]).toBe(`GET /api/packs/${PACK_ID}`);
  });

  it('makes one agent choice for the whole pack', async () => {
    api.packs.set(PACK_ID, pack([item('alpha', C_ALPHA), item('beta', C_BETA)]));
    await installCommand([LINK], { local: true, agent: ['cursor'] });
    expect(process.exitCode).toBe(0);
    expect(existsSync(join(PROJ, '.agents/skills/alpha/SKILL.md'))).toBe(true);
    expect(existsSync(join(PROJ, '.agents/skills/beta/SKILL.md'))).toBe(true);
    expect(existsSync(join(PROJ, '.claude/skills'))).toBe(false);
    const lock = await readLock(join(PROJ, 'ayc-lock.json'));
    expect(lock?.skills['octo/repo@alpha'].targets).toEqual(['cursor']);
  });

  it('does not bypass the integrity check: a tampered item is not written, the rest still install', async () => {
    const tampered = served('beta', C_BETA);
    tampered.envelope = { ...tampered.envelope, sha256: '0'.repeat(64) };
    api.skills.set('octo/repo/beta', tampered);
    api.packs.set(PACK_ID, pack([item('alpha', C_ALPHA), item('beta', C_BETA)]));

    await installCommand([LINK], { local: true });

    expect(process.exitCode).toBe(1);
    expect(existsSync(join(PROJ, '.claude/skills/alpha/SKILL.md'))).toBe(true);
    expect(existsSync(join(PROJ, '.claude/skills/beta'))).toBe(false);
    expect(errText()).toContain('SHA mismatch');
    expect(errText()).toContain('octo/repo@beta');
  });

  it('keeps the pin: a skill that moved to another commit is not installed', async () => {
    api.skills.set('octo/repo/beta', served('beta', 'c3'.repeat(20)));
    api.packs.set(PACK_ID, pack([item('beta', C_BETA)]));

    await installCommand([LINK], { local: true });

    expect(process.exitCode).toBe(1);
    expect(existsSync(join(PROJ, '.claude/skills/beta'))).toBe(false);
    expect(downloads()).toEqual([]); // refused before the snapshot was fetched
  });

  it('installs nothing when the pack lists a revoked or replaced skill', async () => {
    api.packs.set(
      PACK_ID,
      pack([item('alpha', C_ALPHA), item('beta', C_BETA, { state: 'revoked', installable: false })]),
    );
    await installCommand([LINK], { local: true });

    expect(process.exitCode).toBe(1);
    expect(existsSync(join(PROJ, '.claude/skills'))).toBe(false);
    expect(downloads()).toEqual([]);
    expect(errText()).toContain('octo/repo@beta');
    expect(errText()).toContain('revoked');
    expect(errText()).toContain('Nothing was installed');
  });

  it('says why a replaced pin cannot install', async () => {
    api.packs.set(PACK_ID, pack([item('alpha', C_ALPHA, { state: 'moved', installable: false })]));
    await installCommand([LINK], { local: true });
    expect(errText()).toContain('newer version');
    expect(downloads()).toEqual([]);
  });

  it('fails clearly for a pack that does not exist, and for a pack mixed with other skills', async () => {
    await expect(installCommand([LINK], { local: true })).rejects.toMatchObject({ code: expect.stringMatching(/^ERR_/) });
    api.packs.set(PACK_ID, pack([item('alpha', C_ALPHA)]));
    await expect(installCommand([LINK, 'octo/repo@alpha'], { local: true })).rejects.toMatchObject({ code: 'ERR_USAGE' });
    await expect(installCommand([LINK], { local: true, version: '1.0.0' })).rejects.toMatchObject({ code: 'ERR_USAGE' });
    expect(downloads()).toEqual([]);
  });

  it('refuses a pack the API describes in a way it does not understand', async () => {
    api.packs.set(PACK_ID, { id: PACK_ID, title: 'x', items: [{ ref: 'not a ref', commit_sha: C_ALPHA }] });
    await expect(installCommand([LINK], { local: true })).rejects.toMatchObject({ code: 'ERR_FORMAT' });
    api.packs.set(PACK_ID, { id: PACK_ID, title: 'x', items: [{ ref: 'octo/repo@alpha' }] });
    await expect(installCommand([LINK], { local: true })).rejects.toMatchObject({ code: 'ERR_FORMAT' });
    api.packs.set(PACK_ID, { id: PACK_ID, title: 'x', items: [] });
    await expect(installCommand([LINK], { local: true })).rejects.toMatchObject({ code: 'ERR_NOT_FOUND' });
  });
});
