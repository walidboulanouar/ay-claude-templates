import { execFileSync } from 'child_process';

/**
 * Helpers for `ayc push`: find the GitHub repository of the current folder,
 * wait for the audit, and describe the result in plain words.
 *
 * Publishing is by GitHub repository only. `ayc push` submits the repository's
 * address, the server audits the exact commit on GitHub, and a skill that passes
 * waits for an admin before anyone can install it.
 */

export interface RepoRef {
  owner: string;
  repo: string;
  /** https://github.com/<owner>/<repo> */
  url: string;
}

/** Accepts https, ssh (git@github.com:o/r.git) and ssh:// remotes. Anything that is not github.com is null. */
export function parseGithubRemote(remote: string): RepoRef | null {
  const text = remote.trim();
  const match =
    /^https:\/\/(?:[^@/]+@)?github\.com\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec(text) ??
    /^git@github\.com:([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec(text) ??
    /^ssh:\/\/git@github\.com\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec(text);
  if (!match) return null;
  const [, owner, repo] = match;
  if (repo === '.' || repo === '..') return null;
  return { owner, repo, url: `https://github.com/${owner}/${repo}` };
}

export type Exec = (file: string, args: string[], options: { cwd: string }) => string;

const defaultExec: Exec = (file, args, options) =>
  execFileSync(file, args, { cwd: options.cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] });

/** The `origin` remote of the git repository at `cwd`, or null when there is none. */
export function readOriginUrl(cwd: string, exec: Exec = defaultExec): string | null {
  try {
    const out = exec('git', ['remote', 'get-url', 'origin'], { cwd }).trim();
    return out || null;
  } catch {
    return null;
  }
}

/** Local changes the server will not see, because it audits what is on GitHub. Empty when everything is pushed. */
export function unpushedWork(cwd: string, exec: Exec = defaultExec): string[] {
  const notes: string[] = [];
  try {
    if (exec('git', ['status', '--porcelain'], { cwd }).trim()) notes.push('You have uncommitted changes.');
  } catch {
    // Not a git checkout we can read: nothing to say.
  }
  try {
    const ahead = exec('git', ['rev-list', '--count', '@{upstream}..HEAD'], { cwd }).trim();
    if (ahead && ahead !== '0') notes.push(`You have ${ahead} commit${ahead === '1' ? '' : 's'} that ${ahead === '1' ? 'is' : 'are'} not pushed.`);
  } catch {
    // No upstream branch.
  }
  return notes;
}

// ---------------------------------------------------------------------------
// The audit result, as /api/me/skills returns it
// ---------------------------------------------------------------------------

export interface PublishFinding {
  rule: string;
  severity: 'block' | 'warn' | 'info';
  file: string | null;
  line: number | null;
  reason: string;
}

export interface PublishSkill {
  version_id: string;
  slug: string;
  name: string;
  status: 'pending_review' | 'approved' | 'rejected' | 'blocked' | 'revoked';
  review_note: string | null;
  findings: PublishFinding[];
}

export interface PublishSubmission {
  job_id: string | null;
  repo_url: string | null;
  commit_sha: string | null;
  job_state: 'queued' | 'processing' | 'done' | 'retrying' | 'failed';
  error: string | null;
  skills: PublishSkill[];
}

/** The audit is over (finished, or it cannot run). */
export function isFinished(s: PublishSubmission): boolean {
  return s.job_state === 'done' || s.job_state === 'failed';
}

export interface WaitOptions {
  intervalMs?: number;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  onTick?: (s: PublishSubmission | null) => void;
}

/**
 * Poll until the submission's audit is over. Returns the submission, or null when
 * the wait ran out (the audit may still finish: the website shows it).
 */
export async function waitForAudit(
  fetchSubmissions: () => Promise<PublishSubmission[]>,
  jobId: string,
  options: WaitOptions = {},
): Promise<PublishSubmission | null> {
  const interval = options.intervalMs ?? 3000;
  const timeout = options.timeoutMs ?? 5 * 60 * 1000;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = options.now ?? Date.now;
  const deadline = now() + timeout;
  for (;;) {
    const found = (await fetchSubmissions()).find((s) => s.job_id === jobId) ?? null;
    options.onTick?.(found);
    if (found && isFinished(found)) return found;
    if (now() >= deadline) return null;
    await sleep(interval);
  }
}

export function formatFinding(f: PublishFinding): string {
  const where = f.file ? `${f.file}${f.line ? `:${f.line}` : ''}` : 'repository';
  return `${where}  ${f.rule}  ${f.reason}`;
}

export interface ReportLine {
  kind: 'ok' | 'wait' | 'bad' | 'text';
  text: string;
}

export const MY_SKILLS_URL = 'https://www.ayclaude.com/me/skills';

/** What `ayc push` prints for a finished audit, and whether to exit with an error. */
export function describeResult(s: PublishSubmission): { lines: ReportLine[]; ok: boolean } {
  const lines: ReportLine[] = [];
  if (s.job_state === 'failed') {
    lines.push({ kind: 'bad', text: s.error ?? 'The audit could not run.' });
    return { lines, ok: false };
  }
  if (s.skills.length === 0) {
    lines.push({ kind: 'bad', text: s.error ?? 'No SKILL.md was found in this repository.' });
    return { lines, ok: false };
  }

  let ok = true;
  for (const skill of s.skills) {
    const blocking = skill.findings.filter((f) => f.severity === 'block');
    const warnings = skill.findings.filter((f) => f.severity === 'warn');
    switch (skill.status) {
      case 'pending_review':
        lines.push({ kind: 'ok', text: `${skill.slug}: passed the audit.` });
        lines.push({
          kind: 'wait',
          text: 'Waiting for review. An admin has to approve it before anyone can install it.',
        });
        break;
      case 'approved':
        lines.push({ kind: 'ok', text: `${skill.slug}: approved and live.` });
        break;
      case 'blocked':
        ok = false;
        lines.push({
          kind: 'bad',
          text: `${skill.slug}: blocked by the audit (${blocking.length} problem${blocking.length === 1 ? '' : 's'}).`,
        });
        break;
      case 'rejected':
        ok = false;
        lines.push({ kind: 'bad', text: `${skill.slug}: rejected.${skill.review_note ? ` ${skill.review_note}` : ''}` });
        break;
      default:
        ok = false;
        lines.push({ kind: 'bad', text: `${skill.slug}: ${skill.status}.` });
    }
    for (const f of blocking) lines.push({ kind: 'text', text: `  ${formatFinding(f)}` });
    if (warnings.length > 0) {
      lines.push({ kind: 'text', text: `  ${warnings.length} warning${warnings.length === 1 ? '' : 's'}:` });
      for (const f of warnings) lines.push({ kind: 'text', text: `    ${formatFinding(f)}` });
    }
  }
  if (!ok) lines.push({ kind: 'text', text: 'Fix the problems, push, and run "ayc push" again.' });
  return { lines, ok };
}
