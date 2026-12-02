import { existsSync } from 'fs';
import { readFile, writeFile } from 'fs/promises';
import { homedir } from 'os';
import { join } from 'path';
import { ensureDir } from '../utils/paths.js';

const CONFIG_DIR = join(homedir(), '.ay-claude');
const CONFIG_FILE = join(CONFIG_DIR, 'config.json');

export interface CLIConfig {
  'api-url'?: string;
  /** `on` or `off`. Install telemetry (see core/telemetry.ts). */
  telemetry?: string;
}

const DEFAULTS: Required<CLIConfig> = {
  'api-url': 'https://www.ayclaude.com',
  telemetry: 'on',
};

export async function loadConfig(): Promise<Required<CLIConfig>> {
  if (!existsSync(CONFIG_FILE)) {
    return { ...DEFAULTS };
  }
  try {
    const raw = await readFile(CONFIG_FILE, 'utf-8');
    const stored: CLIConfig = JSON.parse(raw);
    return { ...DEFAULTS, ...stored };
  } catch {
    return { ...DEFAULTS };
  }
}

export async function saveConfig(config: CLIConfig): Promise<void> {
  await ensureDir(CONFIG_DIR);
  const current = await loadConfig();
  const merged = { ...current, ...config };
  await writeFile(CONFIG_FILE, JSON.stringify(merged, null, 2));
}

export async function getConfigValue(key: keyof CLIConfig): Promise<string> {
  const config = await loadConfig();
  return config[key];
}

export async function setConfigValue(key: keyof CLIConfig, value: string): Promise<void> {
  await saveConfig({ [key]: value });
}

export function getApiUrl(): Promise<string> {
  // Env override (highest precedence) — used by the e2e harness to point the
  // CLI at a local mock API, and handy for staging. No secrets involved.
  const envUrl = process.env.AY_CLAUDE_API_URL;
  if (envUrl) {
    return Promise.resolve(envUrl);
  }
  return getConfigValue('api-url');
}
