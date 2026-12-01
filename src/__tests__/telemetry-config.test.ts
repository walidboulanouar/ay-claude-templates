import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync } from 'fs';
import { mkdtemp, readFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

// The config folder is ~/.ay-claude, so point the home folder at a temp folder.
let home: string;
vi.mock('os', async () => {
  const actual = await vi.importActual<typeof import('os')>('os');
  return { ...actual, homedir: () => home };
});

let configCommand: typeof import('../commands/config.js').configCommand;
let loadConfig: typeof import('../core/config.js').loadConfig;
let reportInstall: typeof import('../core/telemetry.js').reportInstall;

const report = { owner: 'octo', repo: 'tools', slug: 'alpha', commit: 'a'.repeat(40), agents: ['claude-code'] };
let logSpy: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'ayc-telemetry-config-'));
  vi.resetModules();
  ({ configCommand } = await import('../commands/config.js'));
  ({ loadConfig } = await import('../core/config.js'));
  ({ reportInstall } = await import('../core/telemetry.js'));
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(async () => {
  logSpy.mockRestore();
  await rm(home, { recursive: true, force: true });
});

describe('ayclaude config set telemetry', () => {
  it('is on by default and listed by config get', async () => {
    expect((await loadConfig()).telemetry).toBe('on');
    await configCommand('get', []);
    expect(logSpy.mock.calls.map((c) => String(c[0])).join('\n')).toContain('telemetry');
  });

  it.each(['off', 'OFF', '0', 'false', 'disable'])('stores %s as off, and telemetry then sends nothing', async (value) => {
    await configCommand('set', ['telemetry', value]);
    expect((await loadConfig()).telemetry).toBe('off');
    expect(JSON.parse(await readFile(join(home, '.ay-claude', 'config.json'), 'utf-8')).telemetry).toBe('off');

    const fetcher = vi.fn();
    const out = reportInstall(report, { env: {}, fetch: fetcher as unknown as typeof fetch, notice: () => {} });
    expect(out.status).toBe('disabled');
    expect(fetcher).not.toHaveBeenCalled();
    // Turned off means nothing is written either, not even the notice marker.
    expect(existsSync(join(home, '.ay-claude', 'telemetry-notice'))).toBe(false);
  });

  it('can be turned back on', async () => {
    await configCommand('set', ['telemetry', 'off']);
    await configCommand('set', ['telemetry', 'on']);
    expect((await loadConfig()).telemetry).toBe('on');
    const notices: string[] = [];
    const out = reportInstall(report, { env: {}, notice: (t) => notices.push(t) });
    expect(out.status).toBe('notice');
    expect(notices).toHaveLength(1);
  });

  it('refuses a value that is not on or off, and keeps the old one', async () => {
    await configCommand('set', ['telemetry', 'off']);
    await expect(configCommand('set', ['telemetry', 'maybe'])).rejects.toMatchObject({ code: 'ERR_USAGE' });
    expect((await loadConfig()).telemetry).toBe('off');
  });

  it('leaves api-url values alone', async () => {
    await configCommand('set', ['api-url', 'https://Staging.Example/']);
    expect((await loadConfig())['api-url']).toBe('https://Staging.Example/');
  });
});
