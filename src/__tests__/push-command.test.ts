import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { PublishSubmission } from '../core/publish.js';

const mocks = vi.hoisted(() => ({
  readOriginUrl: vi.fn(),
  unpushedWork: vi.fn(),
  submitRepo: vi.fn(),
  getMySkills: vi.fn(),
  getToken: vi.fn(),
  isTokenValid: vi.fn(),
  login: vi.fn(),
}));

// Only the git reads are replaced; waiting and describing the result are the real code.
vi.mock('../core/publish.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../core/publish.js')>();
  return { ...actual, readOriginUrl: mocks.readOriginUrl, unpushedWork: mocks.unpushedWork };
});
vi.mock('../core/api-client.js', () => ({
  getAPIClient: () => ({ submitRepo: mocks.submitRepo, getMySkills: mocks.getMySkills }),
}));
vi.mock('../core/auth.js', () => ({
  SecureTokenStorage: { getToken: mocks.getToken, isTokenValid: mocks.isTokenValid },
  CLIAuthentication: class {
    login = mocks.login;
  },
}));

function submission(over: Partial<PublishSubmission> = {}): PublishSubmission {
  return { job_id: 'j1', repo_url: 'https://github.com/octo/skills', commit_sha: 'a'.repeat(40), job_state: 'done', error: null, skills: [], ...over };
}

describe('pushCommand', () => {
  let logs: string[];

  beforeEach(() => {
    vi.resetAllMocks();
    logs = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => void logs.push(args.join(' ')));
    mocks.readOriginUrl.mockReturnValue('git@github.com:octo/skills.git');
    mocks.unpushedWork.mockReturnValue([]);
    mocks.getToken.mockResolvedValue({ accessToken: 't', expiresAt: new Date(Date.now() + 3600_000) });
    mocks.isTokenValid.mockResolvedValue(true);
    mocks.submitRepo.mockResolvedValue({ job_id: 'j1', state: 'queued', repo_url: 'https://github.com/octo/skills', commit_sha: 'a'.repeat(40), deduplicated: false });
  });
  afterEach(() => vi.restoreAllMocks());

  const run = async () => (await import('../commands/push.js')).pushCommand();

  it('needs a git repository with an origin', async () => {
    mocks.readOriginUrl.mockReturnValue(null);
    await expect(run()).rejects.toMatchObject({ code: 'ERR_NOT_FOUND' });
    expect(mocks.submitRepo).not.toHaveBeenCalled();
  });

  it('refuses a remote that is not on GitHub', async () => {
    mocks.readOriginUrl.mockReturnValue('git@gitlab.com:octo/skills.git');
    await expect(run()).rejects.toMatchObject({ code: 'ERR_INVALID_INPUT' });
    expect(mocks.submitRepo).not.toHaveBeenCalled();
  });

  it('submits the repository address, then prints "waiting for review" when the skill passes', async () => {
    mocks.getMySkills.mockResolvedValue({
      submissions: [submission({ skills: [{ version_id: 'v1', slug: 'octo/skills/skills', name: 'skills', status: 'pending_review', review_note: null, findings: [] }] })],
    });
    await run();
    expect(mocks.submitRepo).toHaveBeenCalledWith('https://github.com/octo/skills');
    const out = logs.join('\n');
    expect(out).toMatch(/octo\/skills\/skills: passed the audit/);
    expect(out).toMatch(/Waiting for review/);
    expect(out).toMatch(/\/me\/skills/);
  });

  it('prints every blocking finding with file and line, and exits with an error', async () => {
    mocks.getMySkills.mockResolvedValue({
      submissions: [
        submission({
          skills: [
            {
              version_id: 'v1', slug: 'octo/skills/skills', name: 'skills', status: 'blocked', review_note: null,
              findings: [{ rule: 'hidden-instruction', severity: 'block', file: 'SKILL.md', line: 19, reason: 'Tells the agent to hide something from the user.' }],
            },
          ],
        }),
      ],
    });
    await expect(run()).rejects.toMatchObject({ code: 'ERR_AUDIT_FAILED' });
    expect(logs.join('\n')).toMatch(/SKILL\.md:19 {2}hidden-instruction {2}Tells the agent to hide something from the user\./);
  });

  it('warns about work that is not pushed', async () => {
    mocks.unpushedWork.mockReturnValue(['You have 1 commit that is not pushed.']);
    mocks.getMySkills.mockResolvedValue({ submissions: [submission({ skills: [{ version_id: 'v1', slug: 'o/r/r', name: 'r', status: 'pending_review', review_note: null, findings: [] }] })] });
    await run();
    expect(logs.join('\n')).toMatch(/not pushed/);
    expect(logs.join('\n')).toMatch(/audit reads what is on GitHub/);
  });

  it('signs in first when there is no valid token', async () => {
    mocks.isTokenValid.mockResolvedValue(false);
    mocks.getMySkills.mockResolvedValue({ submissions: [submission({ error: 'No SKILL.md file found in this repository.' })] });
    await expect(run()).rejects.toMatchObject({ code: 'ERR_AUDIT_FAILED' });
    expect(mocks.login).toHaveBeenCalledTimes(1);
  });

  it('passes a server refusal on to the user', async () => {
    mocks.submitRepo.mockRejectedValue(Object.assign(new Error('You can only publish repositories you own'), { code: 'ERR_FORBIDDEN' }));
    await expect(run()).rejects.toMatchObject({ code: 'ERR_FORBIDDEN' });
  });
});
