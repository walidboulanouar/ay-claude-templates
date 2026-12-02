import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync } from 'fs';
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  TELEMETRY_NOTICE,
  TELEMETRY_TIMEOUT_MS,
  isCiEnvironment,
  optOutReason,
  reportInstall,
  type InstallReport,
} from '../core/telemetry.js';

const COMMIT = 'a'.repeat(40);
const report: InstallReport = { owner: 'octo', repo: 'tools', slug: 'alpha', commit: COMMIT, agents: ['claude-code', 'cursor'] };

/** An environment with nothing that turns telemetry off. */
const CLEAN: NodeJS.ProcessEnv = {};

let dir: string;
let calls: Array<{ url: string; init: RequestInit }>;
let notices: string[];

const okFetch = (async (url: string | URL | Request, init?: RequestInit) => {
  calls.push({ url: String(url), init: init as RequestInit });
  return new Response(null, { status: 204 });
}) as typeof fetch;

/** Run the first install (which only prints the notice) so the next one may send. */
function acknowledge(deps: Parameters<typeof reportInstall>[1] = {}) {
  expect(reportInstall(report, { env: CLEAN, configDir: dir, fetch: okFetch, notice: (t) => notices.push(t), ...deps }).status).toBe('notice');
  notices.length = 0;
}

const deps = (extra: Parameters<typeof reportInstall>[1] = {}) => ({
  env: CLEAN,
  configDir: dir,
  fetch: okFetch,
  notice: (t: string) => notices.push(t),
  cliVersion: '9.9.9',
  ...extra,
});

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ayc-telemetry-'));
  calls = [];
  notices = [];
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('opt-outs', () => {
  it.each([
    ['DO_NOT_TRACK=1', { DO_NOT_TRACK: '1' }],
    ['DO_NOT_TRACK=true', { DO_NOT_TRACK: 'true' }],
    ['AYC_TELEMETRY=0', { AYC_TELEMETRY: '0' }],
    ['AYC_TELEMETRY=off', { AYC_TELEMETRY: 'off' }],
    ['AYC_TELEMETRY=false', { AYC_TELEMETRY: 'false' }],
    ['CI=true', { CI: 'true' }],
    ['CI=1', { CI: '1' }],
    ['GITHUB_ACTIONS', { GITHUB_ACTIONS: 'true' }],
    ['GITLAB_CI', { GITLAB_CI: 'true' }],
    ['JENKINS_URL', { JENKINS_URL: 'https://ci.example' }],
    ['a test runner', { VITEST: 'true' }],
  ])('sends nothing and shows nothing with %s', async (_name, env) => {
    // Even after the notice was acknowledged on an earlier run.
    await writeFile(join(dir, 'telemetry-notice'), 'seen\n');
    const out = reportInstall(report, deps({ env }));
    expect(out.status).toBe('disabled');
    expect(out.reason).toBeTruthy();
    expect(calls).toHaveLength(0);
    expect(notices).toHaveLength(0);
  });

  it('is off after `config set telemetry off`, and creates nothing on disk', async () => {
    await writeFile(join(dir, 'config.json'), JSON.stringify({ telemetry: 'off' }));
    const out = reportInstall(report, deps());
    expect(out).toMatchObject({ status: 'disabled', reason: expect.stringContaining('telemetry off') });
    expect(calls).toHaveLength(0);
    expect(notices).toHaveLength(0);
    expect(existsSync(join(dir, 'telemetry-notice'))).toBe(false);
  });

  it('does not treat 0 or false in DO_NOT_TRACK, or on in AYC_TELEMETRY, as an opt-out', () => {
    expect(optOutReason({ DO_NOT_TRACK: '0' }, undefined)).toBeNull();
    expect(optOutReason({ DO_NOT_TRACK: 'false' }, undefined)).toBeNull();
    expect(optOutReason({ AYC_TELEMETRY: '1' }, undefined)).toBeNull();
    expect(optOutReason({ CI: 'false' }, 'on')).toBeNull();
    expect(optOutReason({}, undefined)).toBeNull();
  });

  it('detects CI systems', () => {
    expect(isCiEnvironment({ CI: 'true' })).toBe(true);
    expect(isCiEnvironment({ CI: '' })).toBe(false);
    expect(isCiEnvironment({ CI: '0' })).toBe(false);
    expect(isCiEnvironment({ BUILDKITE: 'true' })).toBe(true);
    expect(isCiEnvironment({ NODE_ENV: 'test' })).toBe(true);
    expect(isCiEnvironment({})).toBe(false);
  });

  it('any one opt-out wins over the rest', () => {
    expect(optOutReason({ AYC_TELEMETRY: '1', DO_NOT_TRACK: '1' }, 'on')).toMatch(/DO_NOT_TRACK/);
    expect(optOutReason({ AYC_TELEMETRY: '1' }, 'off')).toMatch(/telemetry off/);
  });
});

describe('the first run', () => {
  it('prints the notice once, remembers it, and sends nothing for that install', async () => {
    const out = reportInstall(report, deps());
    expect(out.status).toBe('notice');
    expect(calls).toHaveLength(0);
    expect(notices).toEqual([TELEMETRY_NOTICE]);
    expect(existsSync(join(dir, 'telemetry-notice'))).toBe(true);
  });

  it('says what is sent, what is not, and how to turn it off', () => {
    for (const part of ['owner', 'repo', 'commit', 'agent ids', 'CLI version', 'paths', 'host name', 'config set telemetry off', 'DO_NOT_TRACK=1', 'AYC_TELEMETRY=0', 'CI']) {
      expect(TELEMETRY_NOTICE).toContain(part);
    }
  });

  it('does not show the notice again, and starts sending from the second install', async () => {
    reportInstall(report, deps());
    notices.length = 0;
    const second = reportInstall(report, deps());
    const third = reportInstall(report, deps());
    expect(second.status).toBe('sent');
    expect(third.status).toBe('sent');
    await Promise.all([second.request, third.request]);
    expect(notices).toHaveLength(0);
    expect(calls).toHaveLength(2);
  });

  it('sends nothing, ever, when the notice cannot be remembered', async () => {
    // The config "folder" is a file, so nothing can be written under it.
    const blocked = join(dir, 'not-a-folder');
    await writeFile(blocked, 'x');
    for (let i = 0; i < 3; i++) {
      const out = reportInstall(report, deps({ configDir: blocked }));
      expect(out.status).toBe('skipped');
    }
    expect(calls).toHaveLength(0);
    expect(notices).toHaveLength(0);
  });
});

describe('what is sent', () => {
  it('posts the event to the configured API and nothing else', async () => {
    acknowledge();
    const out = reportInstall(report, deps());
    await out.request;
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0];
    expect(url).toBe('https://www.ayclaude.com/api/telemetry/install');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ 'content-type': 'application/json' });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.credentials).toBeUndefined();
    expect(JSON.parse(init.body as string)).toEqual({
      owner: 'octo',
      repo: 'tools',
      slug: 'alpha',
      version_commit: COMMIT,
      agents: ['claude-code', 'cursor'],
      cli_version: '9.9.9',
      source: 'cli',
    });
  });

  it('has exactly these fields: no path, host name, user name, id or token', async () => {
    acknowledge();
    // Extra properties on the report (a bug, or a future field) must not leak into the request.
    const leaky = { ...report, hostname: 'laptop', path: '/Users/me/project', user: 'me', token: 'secret' } as InstallReport;
    await reportInstall(leaky, deps()).request;
    const body = calls[0].init.body as string;
    expect(Object.keys(JSON.parse(body)).sort()).toEqual(['agents', 'cli_version', 'owner', 'repo', 'slug', 'source', 'version_commit']);
    for (const leak of ['laptop', '/Users/me', 'secret']) expect(body).not.toContain(leak);
    expect(Object.keys(calls[0].init.headers as object)).toEqual(['content-type']);
  });

  it('lower-cases the commit and lists each agent once', async () => {
    acknowledge();
    await reportInstall({ ...report, commit: 'ABCDEF1234', agents: ['cursor', 'cursor', 'codex'] }, deps()).request;
    expect(JSON.parse(calls[0].init.body as string)).toMatchObject({ version_commit: 'abcdef1234', agents: ['cursor', 'codex'] });
  });

  it('uses AY_CLAUDE_API_URL, then the api-url setting, and drops a trailing slash', async () => {
    acknowledge();
    await writeFile(join(dir, 'config.json'), JSON.stringify({ 'api-url': 'https://staging.example/' }));
    await reportInstall(report, deps()).request;
    await reportInstall(report, deps({ env: { AY_CLAUDE_API_URL: 'http://127.0.0.1:9999/' } })).request;
    expect(calls.map((c) => c.url)).toEqual([
      'https://staging.example/api/telemetry/install',
      'http://127.0.0.1:9999/api/telemetry/install',
    ]);
  });

  it('skips an install with no usable commit or no agents', async () => {
    acknowledge();
    for (const bad of [{ commit: undefined }, { commit: 'nope' }, { commit: 'abc' }, { agents: [] }]) {
      expect(reportInstall({ ...report, ...bad } as InstallReport, deps()).status).toBe('skipped');
    }
    expect(calls).toHaveLength(0);
  });
});

describe('never blocks or slows an install', () => {
  it('returns at once while the request is still waiting, and never throws', () => {
    acknowledge();
    const hang = (() => new Promise(() => {})) as unknown as typeof fetch;
    const started = Date.now();
    const out = reportInstall(report, deps({ fetch: hang }));
    expect(Date.now() - started).toBeLessThan(100);
    expect(out.status).toBe('sent');
  });

  it('gives up after 1.5 seconds', async () => {
    expect(TELEMETRY_TIMEOUT_MS).toBe(1500);
    acknowledge();
    let signal: AbortSignal | undefined;
    const slow = ((_url: unknown, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        signal = init.signal as AbortSignal;
        signal.addEventListener('abort', () => reject(new Error('aborted')));
      })) as unknown as typeof fetch;

    vi.useFakeTimers();
    try {
      const out = reportInstall(report, deps({ fetch: slow }));
      await vi.advanceTimersByTimeAsync(TELEMETRY_TIMEOUT_MS - 1);
      expect(signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(2);
      expect(signal?.aborted).toBe(true);
      await out.request; // the failure is swallowed
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores a failing request, a server error and a fetch that throws at once', async () => {
    acknowledge();
    const failing = (async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    const broken = (() => {
      throw new Error('synchronous');
    }) as unknown as typeof fetch;
    const serverError = (async () => new Response('nope', { status: 500 })) as unknown as typeof fetch;
    for (const f of [failing, broken, serverError]) {
      const out = reportInstall(report, deps({ fetch: f }));
      expect(out.status).toBe('sent');
      await expect(out.request).resolves.toBeUndefined();
    }
  });

  it('records the notice in the marker file only', async () => {
    reportInstall(report, deps());
    const marker = await readFile(join(dir, 'telemetry-notice'), 'utf-8');
    expect(marker).toMatch(/^\d{4}-\d\d-\d\dT/);
  });
});
