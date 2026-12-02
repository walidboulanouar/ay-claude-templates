import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

/**
 * Install telemetry: after a successful install the CLI tells the registry which
 * skill was installed so the leaderboards can count it.
 *
 * What is sent, and nothing else:
 *   { owner, repo, slug, version_commit, agents: [ids], cli_version, source: "cli" }
 * No file path, no host name, no user name, no account id. The server keeps no IP
 * address either (it stores a salted hash that changes every day).
 *
 * It is off, and sends nothing, when any of these is true:
 *   - DO_NOT_TRACK=1
 *   - AYC_TELEMETRY=0
 *   - a CI system or a test runner is detected
 *   - `ayclaude config set telemetry off`
 *
 * The first time telemetry would run, the CLI prints a notice instead, remembers
 * that it did, and sends nothing for that install, so nobody is counted before
 * they have seen how to say no. If the notice cannot be remembered (read-only
 * home folder) nothing is ever sent.
 *
 * Sending never blocks or slows an install: the request starts and the install
 * carries on. It gives up after 1.5 seconds, and every failure is ignored.
 */

export const TELEMETRY_TIMEOUT_MS = 1500;
export const DEFAULT_API_URL = 'https://www.ayclaude.com';

export const TELEMETRY_NOTICE = [
  'ayclaude counts installs so the leaderboards can show what people use.',
  '  Sent after an install: the skill (owner, repo, name), its commit, the agent ids you installed for, and the CLI version.',
  '  Never sent: file paths, host name, user name or any account id. The server does not keep your IP address.',
  '  Turn it off any time: ayclaude config set telemetry off   (or set DO_NOT_TRACK=1 or AYC_TELEMETRY=0). It is always off in CI.',
  '  Nothing is sent for this install.',
].join('\n');

/** The one shape that is ever sent. */
export interface InstallEventPayload {
  owner: string;
  repo: string;
  slug: string;
  version_commit: string;
  agents: string[];
  cli_version: string;
  source: 'cli';
}

export interface InstallReport {
  owner: string;
  repo: string;
  slug: string;
  /** Commit of the installed snapshot. */
  commit: string | undefined;
  /** Agent ids the skill was installed for. */
  agents: string[];
}

export type TelemetryStatus =
  | 'sent'
  | 'notice'
  | 'disabled'
  | 'skipped';

export interface TelemetryOutcome {
  status: TelemetryStatus;
  /** Why nothing was sent, for tests and --verbose. */
  reason?: string;
  /** Settles when the request ended (answered, failed or timed out). Never rejects. Callers do not wait for it. */
  request?: Promise<void>;
}

export interface TelemetryDeps {
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  /** The ~/.ay-claude folder (config and notice marker). */
  configDir?: string;
  /** Where the notice goes. Default: stderr. */
  notice?: (text: string) => void;
  timeoutMs?: number;
  cliVersion?: string;
}

const FALSEY = new Set(['', '0', 'false', 'off', 'no']);

/** CI systems, and test runners: places where nobody can read a notice or has agreed to anything. */
const CI_VARIABLES = [
  'GITHUB_ACTIONS',
  'GITLAB_CI',
  'CIRCLECI',
  'TRAVIS',
  'BUILDKITE',
  'JENKINS_URL',
  'TF_BUILD',
  'TEAMCITY_VERSION',
  'DRONE',
  'CODEBUILD_BUILD_ID',
  'APPVEYOR',
  'BITBUCKET_BUILD_NUMBER',
  'CF_PAGES',
  'NETLIFY',
  'VERCEL',
];

export function isCiEnvironment(env: NodeJS.ProcessEnv): boolean {
  const ci = env.CI;
  if (ci !== undefined && !FALSEY.has(ci.toLowerCase())) return true;
  if (env.NODE_ENV === 'test' || env.VITEST !== undefined) return true;
  return CI_VARIABLES.some((name) => env[name] !== undefined && env[name] !== '');
}

/** Why telemetry is off, or null when nothing turns it off. `setting` is the value of `config telemetry`. */
export function optOutReason(env: NodeJS.ProcessEnv, setting: string | undefined): string | null {
  const dnt = env.DO_NOT_TRACK;
  if (dnt !== undefined && !FALSEY.has(dnt.toLowerCase())) return 'DO_NOT_TRACK is set';
  const own = env.AYC_TELEMETRY;
  if (own !== undefined && FALSEY.has(own.toLowerCase())) return 'AYC_TELEMETRY is off';
  if (isCiEnvironment(env)) return 'CI or test environment';
  if (setting !== undefined && FALSEY.has(setting.trim().toLowerCase())) return 'turned off with config telemetry off';
  return null;
}

function defaultConfigDir(): string {
  return join(homedir(), '.ay-claude');
}

function readConfigSync(dir: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf-8')) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function packageVersion(): string {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const pkg = JSON.parse(readFileSync(resolve(here, '../../package.json'), 'utf-8')) as { version?: string };
    return pkg.version || 'unknown';
  } catch {
    return 'unknown';
  }
}

const COMMIT = /^[0-9a-f]{7,40}$/i;

/** Remember that the notice was shown. False when that could not be written. */
function rememberNotice(marker: string): boolean {
  try {
    mkdirSync(dirname(marker), { recursive: true });
  } catch {
    return false;
  }
  try {
    writeFileSync(marker, `${new Date().toISOString()}\n`, { flag: 'wx' });
    return true;
  } catch {
    // Another process may have written it between our check and our write.
    return existsSync(marker);
  }
}

/**
 * Report one finished install. Returns at once; never throws. See the header for
 * when this sends nothing.
 */
export function reportInstall(report: InstallReport, deps: TelemetryDeps = {}): TelemetryOutcome {
  try {
    const env = deps.env ?? process.env;
    const dir = deps.configDir ?? defaultConfigDir();
    const config = readConfigSync(dir);

    const off = optOutReason(env, typeof config.telemetry === 'string' ? config.telemetry : undefined);
    if (off) return { status: 'disabled', reason: off };

    // Nothing is sent before the person has been told. The first run prints the notice and stops.
    const marker = join(dir, 'telemetry-notice');
    if (!existsSync(marker)) {
      const remembered = rememberNotice(marker);
      if (!remembered) return { status: 'skipped', reason: 'could not remember the notice' };
      (deps.notice ?? ((text: string) => console.error(text)))(TELEMETRY_NOTICE);
      return { status: 'notice' };
    }

    if (!report.commit || !COMMIT.test(report.commit)) return { status: 'skipped', reason: 'no commit to report' };
    if (report.agents.length === 0) return { status: 'skipped', reason: 'no agents' };

    const payload: InstallEventPayload = {
      owner: report.owner,
      repo: report.repo,
      slug: report.slug,
      version_commit: report.commit.toLowerCase(),
      agents: [...new Set(report.agents)],
      cli_version: deps.cliVersion ?? packageVersion(),
      source: 'cli',
    };

    const base = (env.AY_CLAUDE_API_URL || (typeof config['api-url'] === 'string' ? config['api-url'] : '') || DEFAULT_API_URL).replace(/\/+$/, '');
    const send = deps.fetch ?? globalThis.fetch;
    if (typeof send !== 'function') return { status: 'skipped', reason: 'no fetch in this Node version' };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? TELEMETRY_TIMEOUT_MS);
    timer.unref?.();
    const request = Promise.resolve()
      .then(() =>
        send(`${base}/api/telemetry/install`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
          signal: controller.signal,
        }),
      )
      .then(
        (res) => {
          // Drain the (empty) answer so the connection can close.
          void res.arrayBuffer?.().catch(() => {});
        },
        () => {
          // Offline, refused, timed out: nobody needs to know.
        },
      )
      .finally(() => clearTimeout(timer));
    return { status: 'sent', request };
  } catch (error) {
    return { status: 'skipped', reason: error instanceof Error ? error.message : String(error) };
  }
}
