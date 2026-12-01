import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { join } from 'path';
import { mkdtemp, rm, readFile } from 'fs/promises';
import { tmpdir } from 'os';
import { existsSync } from 'fs';

// We'll test config functions by mocking the config dir path
let tempDir: string;

vi.mock('os', async () => {
  const actual = await vi.importActual<typeof import('os')>('os');
  return {
    ...actual,
    homedir: () => tempDir,
  };
});

// Import after mock setup
let loadConfig: typeof import('../core/config.js').loadConfig;
let saveConfig: typeof import('../core/config.js').saveConfig;
let getConfigValue: typeof import('../core/config.js').getConfigValue;
let setConfigValue: typeof import('../core/config.js').setConfigValue;
let getApiUrl: typeof import('../core/config.js').getApiUrl;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'ay-claude-test-'));
  // Re-import to pick up new tempDir
  vi.resetModules();
  const mod = await import('../core/config.js');
  loadConfig = mod.loadConfig;
  saveConfig = mod.saveConfig;
  getConfigValue = mod.getConfigValue;
  setConfigValue = mod.setConfigValue;
  getApiUrl = mod.getApiUrl;
});

afterEach(async () => {
  if (tempDir && existsSync(tempDir)) {
    await rm(tempDir, { recursive: true, force: true });
  }
});

describe('config', () => {
  it('loadConfig returns defaults when no config file exists', async () => {
    const config = await loadConfig();
    expect(config['api-url']).toBe('https://www.ayclaude.com');
  });

  it('saveConfig creates config file and merges values', async () => {
    await saveConfig({ 'api-url': 'https://custom.api.com' });

    const configPath = join(tempDir, '.ay-claude', 'config.json');
    expect(existsSync(configPath)).toBe(true);

    const raw = await readFile(configPath, 'utf-8');
    const stored = JSON.parse(raw);
    expect(stored['api-url']).toBe('https://custom.api.com');
  });

  it('loadConfig reads saved values', async () => {
    await saveConfig({ 'api-url': 'https://saved.api.com' });
    const config = await loadConfig();
    expect(config['api-url']).toBe('https://saved.api.com');
  });

  it('getConfigValue returns specific key', async () => {
    await saveConfig({ 'api-url': 'https://specific.api.com' });
    const value = await getConfigValue('api-url');
    expect(value).toBe('https://specific.api.com');
  });

  it('setConfigValue updates a single key', async () => {
    await setConfigValue('api-url', 'https://updated.api.com');
    const value = await getConfigValue('api-url');
    expect(value).toBe('https://updated.api.com');
  });

  it('getApiUrl returns the api-url config value', async () => {
    const url = await getApiUrl();
    expect(url).toBe('https://www.ayclaude.com');

    await setConfigValue('api-url', 'https://overridden.com');
    const updated = await getApiUrl();
    expect(updated).toBe('https://overridden.com');
  });

  it('loadConfig handles corrupted JSON gracefully', async () => {
    const configDir = join(tempDir, '.ay-claude');
    const { mkdir, writeFile } = await import('fs/promises');
    await mkdir(configDir, { recursive: true });
    await writeFile(join(configDir, 'config.json'), 'NOT VALID JSON');

    const config = await loadConfig();
    expect(config['api-url']).toBe('https://www.ayclaude.com');
  });
});
