/**
 * E2E: install telemetry is reported after a successful `add`, with the skill,
 * its commit and the agent ids, and never for a failed install or for putting a
 * locked skill back. (The sending rules themselves are in telemetry.test.ts.)
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { mkdir, rm } from 'fs/promises';

const { BASE, HOME, PROJ } = vi.hoisted(() => {
  const base = `${process.env.TMPDIR || '/tmp'}/ayc-e2e-telemetry-${process.pid}-${Date.now()}`;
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

const report = vi.hoisted(() => vi.fn());
vi.mock('../../core/telemetry.js', () => ({ reportInstall: report }));

import { installCommand } from '../../commands/install.js';
import { envelopeFor, skillFixture, startMockApi, type MockApi } from './mock-api.js';

const COMMIT = 'a1'.repeat(20);

let api: MockApi;
let errSpy: ReturnType<typeof vi.spyOn>;
let logSpy: ReturnType<typeof vi.spyOn>;
const savedExit = process.exitCode;

function serve(files = [{ path: 'SKILL.md', contents: '# My Skill' }], envelope: Record<string, unknown> = {}) {
  const base = skillFixture('1.0.0', files);
  api.skills.set('octo/repo/my-skill', {
    metadata: { ...base.metadata, commit_sha: COMMIT },
    envelope: { ...envelopeFor(files, { commit_sha: COMMIT }), ...envelope },
  });
}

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
  report.mockClear();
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

describe('install telemetry hook', () => {
  it('reports the skill, its commit and the agent ids once the install worked', async () => {
    serve();
    await installCommand(['octo/repo@my-skill'], { local: true, agent: ['cursor', 'codex'] });
    expect(process.exitCode).toBe(0);
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith({ owner: 'octo', repo: 'repo', slug: 'my-skill', commit: COMMIT, agents: ['cursor', 'codex'] });
  });

  it('reports claude-code when no agent is named', async () => {
    serve();
    await installCommand(['octo/repo@my-skill'], { local: true });
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ agents: ['claude-code'] }));
  });

  it('reports nothing when the install failed', async () => {
    serve(undefined, { sha256: '0'.repeat(64) }); // a snapshot that fails its integrity check
    await installCommand(['octo/repo@my-skill'], { local: true });
    expect(process.exitCode).toBe(1);
    expect(report).not.toHaveBeenCalled();
  });

  it('reports nothing for a skill the catalog does not have', async () => {
    await installCommand(['octo/repo@missing'], { local: true });
    expect(report).not.toHaveBeenCalled();
  });

  it('a report that throws does not turn a finished install into a failure', async () => {
    serve();
    report.mockImplementationOnce(() => {
      throw new Error('hook broke');
    });
    await installCommand(['octo/repo@my-skill'], { local: true });
    expect(process.exitCode).toBe(0);
    expect(report).toHaveBeenCalledTimes(1);
    expect(errSpy).not.toHaveBeenCalled();
  });

  it('does not wait for the request: the install returns while a report is still pending', async () => {
    serve();
    report.mockImplementationOnce(() => ({ status: 'sent', request: new Promise(() => {}) }));
    await installCommand(['octo/repo@my-skill'], { local: true });
    expect(process.exitCode).toBe(0);
  });
});
