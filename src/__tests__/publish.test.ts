import { describe, it, expect } from 'vitest';
import {
  describeResult,
  formatFinding,
  isFinished,
  parseGithubRemote,
  readOriginUrl,
  unpushedWork,
  waitForAudit,
  type PublishSubmission,
} from '../core/publish.js';

describe('parseGithubRemote', () => {
  it.each([
    'https://github.com/octo/skills',
    'https://github.com/octo/skills.git',
    'https://github.com/octo/skills/',
    'https://ghp_token123@github.com/octo/skills.git',
    'git@github.com:octo/skills.git',
    'git@github.com:octo/skills',
    'ssh://git@github.com/octo/skills.git',
  ])('reads %s', (remote) => {
    expect(parseGithubRemote(remote)).toEqual({ owner: 'octo', repo: 'skills', url: 'https://github.com/octo/skills' });
  });

  it('keeps dots in the repository name', () => {
    expect(parseGithubRemote('git@github.com:octo/my.skills.git')?.repo).toBe('my.skills');
  });

  it.each([
    'https://gitlab.com/octo/skills',
    'git@gitlab.com:octo/skills.git',
    'https://github.com.evil.example/octo/skills',
    'https://github.com/octo',
    'https://github.com/octo/skills/tree/main',
    '/home/me/skills',
    '',
  ])('does not read %s', (remote) => {
    expect(parseGithubRemote(remote)).toBeNull();
  });
});

describe('git helpers', () => {
  it('reads the origin remote, or null when git fails', () => {
    expect(readOriginUrl('/x', () => 'https://github.com/octo/skills\n')).toBe('https://github.com/octo/skills');
    expect(readOriginUrl('/x', () => '  \n')).toBeNull();
    expect(
      readOriginUrl('/x', () => {
        throw new Error('not a git repository');
      }),
    ).toBeNull();
  });

  it('reports uncommitted changes and unpushed commits', () => {
    const exec = (_f: string, args: string[]) => (args[0] === 'status' ? ' M SKILL.md\n' : '2\n');
    expect(unpushedWork('/x', exec)).toEqual(['You have uncommitted changes.', 'You have 2 commits that are not pushed.']);
    const one = (_f: string, args: string[]) => (args[0] === 'status' ? '' : '1\n');
    expect(unpushedWork('/x', one)).toEqual(['You have 1 commit that is not pushed.']);
  });

  it('says nothing when everything is pushed or git cannot tell', () => {
    expect(unpushedWork('/x', (_f, args) => (args[0] === 'status' ? '' : '0\n'))).toEqual([]);
    expect(
      unpushedWork('/x', () => {
        throw new Error('no upstream');
      }),
    ).toEqual([]);
  });
});

function submission(over: Partial<PublishSubmission> = {}): PublishSubmission {
  return { job_id: 'j1', repo_url: 'https://github.com/octo/skills', commit_sha: 'a'.repeat(40), job_state: 'done', error: null, skills: [], ...over };
}

describe('waitForAudit', () => {
  it('polls until the job is done', async () => {
    const states: PublishSubmission[][] = [
      [submission({ job_state: 'queued' })],
      [submission({ job_state: 'processing' })],
      [submission({ job_state: 'done' })],
    ];
    let calls = 0;
    const sleeps: number[] = [];
    const result = await waitForAudit(async () => states[Math.min(calls++, states.length - 1)], 'j1', {
      intervalMs: 10,
      sleep: async (ms) => void sleeps.push(ms),
    });
    expect(result?.job_state).toBe('done');
    expect(calls).toBe(3);
    expect(sleeps).toEqual([10, 10]);
  });

  it('ignores other jobs and stops on a failed one', async () => {
    const result = await waitForAudit(
      async () => [submission({ job_id: 'other', job_state: 'done' }), submission({ job_state: 'failed', error: 'too big' })],
      'j1',
      { sleep: async () => {} },
    );
    expect(result?.error).toBe('too big');
  });

  it('gives up with null when the audit takes too long', async () => {
    let now = 0;
    const result = await waitForAudit(async () => [submission({ job_state: 'queued' })], 'j1', {
      timeoutMs: 1000,
      intervalMs: 400,
      now: () => now,
      sleep: async (ms) => void (now += ms),
    });
    expect(result).toBeNull();
    expect(now).toBeGreaterThanOrEqual(1000);
  });

  it('keeps waiting while the job is not listed yet', async () => {
    let calls = 0;
    const result = await waitForAudit(async () => (calls++ < 2 ? [] : [submission()]), 'j1', { sleep: async () => {} });
    expect(result?.job_state).toBe('done');
  });

  it('knows when a submission is finished', () => {
    expect(isFinished(submission({ job_state: 'done' }))).toBe(true);
    expect(isFinished(submission({ job_state: 'failed' }))).toBe(true);
    for (const s of ['queued', 'processing', 'retrying'] as const) expect(isFinished(submission({ job_state: s }))).toBe(false);
  });
});

describe('describeResult', () => {
  const skill = (over: Partial<PublishSubmission['skills'][number]>): PublishSubmission['skills'][number] => ({
    version_id: 'v1', slug: 'octo/skills/skills', name: 'skills', status: 'pending_review', review_note: null, findings: [], ...over,
  });

  it('says a passing skill is waiting for review', () => {
    const { lines, ok } = describeResult(submission({ skills: [skill({})] }));
    expect(ok).toBe(true);
    expect(lines).toEqual([
      { kind: 'ok', text: 'octo/skills/skills: passed the audit.' },
      { kind: 'wait', text: 'Waiting for review. An admin has to approve it before anyone can install it.' },
    ]);
  });

  it('lists every blocking finding with file, line, rule and reason', () => {
    const { lines, ok } = describeResult(
      submission({
        skills: [
          skill({
            status: 'blocked',
            findings: [
              { rule: 'blocked-binary-content', severity: 'block', file: 'libcurl.dll', line: null, reason: 'A Windows executable hidden behind a .dll extension.' },
              { rule: 'hidden-instruction', severity: 'block', file: 'SKILL.md', line: 19, reason: 'Tells the agent to hide something from the user.' },
              { rule: 'file-write', severity: 'warn', file: 'run.js', line: 4, reason: 'Writes to the filesystem.' },
            ],
          }),
        ],
      }),
    );
    expect(ok).toBe(false);
    const text = lines.map((l) => l.text);
    expect(text).toContain('octo/skills/skills: blocked by the audit (2 problems).');
    expect(text).toContain('  libcurl.dll  blocked-binary-content  A Windows executable hidden behind a .dll extension.');
    expect(text).toContain('  SKILL.md:19  hidden-instruction  Tells the agent to hide something from the user.');
    expect(text).toContain('    run.js:4  file-write  Writes to the filesystem.');
    expect(text.at(-1)).toMatch(/Fix the problems/);
  });

  it('shows the reviewer note for a rejection', () => {
    const { lines, ok } = describeResult(submission({ skills: [skill({ status: 'rejected', review_note: 'Explain what it does.' })] }));
    expect(ok).toBe(false);
    expect(lines[0].text).toBe('octo/skills/skills: rejected. Explain what it does.');
  });

  it('reports a job that could not run, and a repository without skills', () => {
    expect(describeResult(submission({ job_state: 'failed', error: 'Too large to audit.' }))).toEqual({
      lines: [{ kind: 'bad', text: 'Too large to audit.' }],
      ok: false,
    });
    expect(describeResult(submission({ error: 'No SKILL.md file found in this repository.' })).ok).toBe(false);
  });

  it('formats a finding without a file', () => {
    expect(formatFinding({ rule: 'max-files', severity: 'block', file: null, line: null, reason: 'Too many files' })).toBe('repository  max-files  Too many files');
  });
});
