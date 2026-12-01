import axios, { type AxiosResponse } from 'axios';
import chalk from 'chalk';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';
import { existsSync } from 'fs';
import { readFile, writeFile } from 'fs/promises';
import open from 'open';
import ora from 'ora';
import { homedir, hostname, userInfo } from 'os';
import { join } from 'path';
import { platform } from 'process';
import { ensureDir } from '../utils/paths.js';
import { getApiUrl } from './config.js';

const SERVICE_NAME = 'ay-claude-cli';
const ACCOUNT_NAME = 'ay-claude-token';
const CLIENT_ID = 'ay-claude-cli';
const AY_CLAUDE_DIR = join(homedir(), '.ay-claude');
const SALT_FILE = join(AY_CLAUDE_DIR, 'device-salt');
const ENCRYPTED_TOKEN_FILE = join(AY_CLAUDE_DIR, 'token.enc');

/** A token with less than this left is renewed before use. */
export const REFRESH_BUFFER_MS = 5 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15_000;

export interface CLIToken {
  accessToken: string;
  refreshToken?: string;
  expiresAt: Date;
  scopes: string[];
  userId: string;
  deviceId: string;
}

// --- Encrypted file fallback for when keytar is unavailable ---

function deriveKey(): Buffer {
  const material = `${hostname()}-${userInfo().username}-${platform}-ay-claude`;
  return createHash('sha256').update(material).digest();
}

async function encryptAndStore(data: string): Promise<void> {
  await ensureDir(AY_CLAUDE_DIR);
  const key = deriveKey();
  const iv = randomBytes(16);
  const cipher = createCipheriv('aes-256-cbc', key, iv);
  const encrypted = Buffer.concat([cipher.update(data, 'utf-8'), cipher.final()]);
  const payload = Buffer.concat([iv, encrypted]);
  // Only the owner may read the token file.
  await writeFile(ENCRYPTED_TOKEN_FILE, payload.toString('base64'), { mode: 0o600 });
}

async function decryptAndRead(): Promise<string | null> {
  if (!existsSync(ENCRYPTED_TOKEN_FILE)) return null;
  try {
    const raw = await readFile(ENCRYPTED_TOKEN_FILE, 'utf-8');
    const payload = Buffer.from(raw, 'base64');
    const iv = payload.subarray(0, 16);
    const encrypted = payload.subarray(16);
    const key = deriveKey();
    const decipher = createDecipheriv('aes-256-cbc', key, iv);
    return decipher.update(encrypted, undefined, 'utf-8') + decipher.final('utf-8');
  } catch {
    return null;
  }
}

// --- Answers from the API ---

/** The RFC 8628 / RFC 6749 error name in an API answer, for example "authorization_pending". */
function oauthErrorOf(error: unknown): string | undefined {
  if (!axios.isAxiosError(error)) return undefined;
  const name = (error.response?.data as { error?: unknown } | undefined)?.error;
  return typeof name === 'string' ? name : undefined;
}

/** True when the server said the token can never work again (as opposed to being unreachable). */
function isPermanentAuthFailure(error: unknown): boolean {
  if (!axios.isAxiosError(error)) return false;
  const name = oauthErrorOf(error);
  if (name === 'invalid_grant' || name === 'access_denied' || name === 'invalid_request' || name === 'unsupported_grant_type') return true;
  return error.response?.status === 401;
}

/** Next wait between polls: RFC 8628 says add 5 seconds after slow_down. */
export function nextPollInterval(currentSeconds: number): number {
  return currentSeconds + 5;
}

/** Show a user code as ABCD-EFGH. */
export function formatUserCode(code: string): string {
  return code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}

function toToken(data: Record<string, unknown>, deviceId: string, userId = ''): CLIToken {
  const expiresIn = Number(data.expires_in);
  const scope = typeof data.scope === 'string' && data.scope ? data.scope : 'publish';
  return {
    accessToken: String(data.access_token),
    refreshToken: typeof data.refresh_token === 'string' ? data.refresh_token : undefined,
    expiresAt: new Date(Date.now() + (Number.isFinite(expiresIn) ? expiresIn : 900) * 1000),
    scopes: scope.split(' ').filter(Boolean),
    userId,
    deviceId,
  };
}

/** Only http(s) pages are opened in the browser, whatever the server sent. */
function isBrowsable(url: unknown): url is string {
  if (typeof url !== 'string') return false;
  try {
    const protocol = new URL(url).protocol;
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

/** One refresh at a time per process: a second use of the same refresh token would look like theft. */
let refreshing: Promise<CLIToken | null> | null = null;

async function renew(token: CLIToken): Promise<CLIToken | null> {
  if (!token.refreshToken) return null;
  const apiUrl = await getApiUrl();
  const response = await axios.post(
    `${apiUrl}/api/auth/token`,
    { grant_type: 'refresh_token', refresh_token: token.refreshToken, client_id: CLIENT_ID },
    { timeout: REQUEST_TIMEOUT_MS },
  );
  const fresh = toToken(response.data, token.deviceId, token.userId);
  await SecureTokenStorage.storeToken(fresh);
  return fresh;
}

/**
 * Renew a stored token. Returns the new token; null when the server refused the
 * refresh token (the stored token is deleted, the person must sign in again);
 * and the old token when the server could not be reached, so being offline does
 * not sign anyone out.
 */
async function renewStored(token: CLIToken): Promise<CLIToken | null> {
  if (!refreshing) {
    refreshing = renew(token).finally(() => {
      refreshing = null;
    });
  }
  try {
    return await refreshing;
  } catch (error) {
    if (isPermanentAuthFailure(error)) {
      await SecureTokenStorage.deleteToken();
      return null;
    }
    return token;
  }
}

/**
 * Secure token storage -- keytar with encrypted-file fallback
 */
export class SecureTokenStorage {
  private static useKeytar = true;

  static async storeToken(token: CLIToken): Promise<void> {
    const tokenData = JSON.stringify({
      accessToken: token.accessToken,
      refreshToken: token.refreshToken,
      expiresAt: token.expiresAt.toISOString(),
      scopes: token.scopes,
      userId: token.userId,
      deviceId: token.deviceId,
    });

    if (this.useKeytar) {
      try {
        await (await import('keytar')).default.setPassword(SERVICE_NAME, ACCOUNT_NAME, tokenData);
        return;
      } catch {
        this.useKeytar = false;
      }
    }
    await encryptAndStore(tokenData);
  }

  /** What is stored, without contacting the server. */
  static async readStored(): Promise<CLIToken | null> {
    let raw: string | null = null;

    if (this.useKeytar) {
      try {
        raw = await (await import('keytar')).default.getPassword(SERVICE_NAME, ACCOUNT_NAME);
      } catch {
        this.useKeytar = false;
      }
    }

    if (!raw) {
      raw = await decryptAndRead();
    }

    if (!raw) return null;

    try {
      const parsed = JSON.parse(raw);
      return { ...parsed, expiresAt: new Date(parsed.expiresAt) };
    } catch {
      return null;
    }
  }

  /**
   * The stored token, renewed first when it has under 5 minutes left (access
   * tokens last 15 minutes). Null when nobody is signed in or the server
   * revoked the sign-in.
   */
  static async getToken(): Promise<CLIToken | null> {
    const stored = await this.readStored();
    if (!stored) return null;
    if (stored.expiresAt.getTime() > Date.now() + REFRESH_BUFFER_MS) return stored;
    if (!stored.refreshToken) return stored;
    return renewStored(stored);
  }

  static async deleteToken(): Promise<void> {
    try { await (await import('keytar')).default.deletePassword(SERVICE_NAME, ACCOUNT_NAME); } catch { /* ignore */ }
    try {
      const { unlink } = await import('fs/promises');
      if (existsSync(ENCRYPTED_TOKEN_FILE)) await unlink(ENCRYPTED_TOKEN_FILE);
    } catch { /* ignore */ }
  }

  static async isTokenValid(): Promise<boolean> {
    const token = await this.getToken();
    if (!token) return false;
    return token.expiresAt.getTime() > Date.now() + REFRESH_BUFFER_MS;
  }
}

// --- Device ID with random salt ---

async function getOrCreateDeviceSalt(): Promise<string> {
  await ensureDir(AY_CLAUDE_DIR);
  if (existsSync(SALT_FILE)) {
    return (await readFile(SALT_FILE, 'utf-8')).trim();
  }
  const salt = randomBytes(16).toString('hex');
  await writeFile(SALT_FILE, salt, { mode: 0o600 });
  return salt;
}

async function getDeviceId(): Promise<string> {
  const salt = await getOrCreateDeviceSalt();
  let machineId: string;
  if (platform === 'win32') {
    const userProfile = process.env.USERPROFILE || process.env.HOME || '';
    machineId = `${hostname()}-${userInfo().username}-${userProfile}-${salt}`;
  } else {
    const uid = userInfo().uid || '';
    machineId = `${hostname()}-${userInfo().username}-${uid}-${salt}`;
  }
  return createHash('sha256').update(machineId).digest('hex').substring(0, 16);
}

export type SessionCheck =
  | { status: 'ok'; login: string | null; email: string | null; roles: string[] }
  | { status: 'revoked' }
  | { status: 'offline' };

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/**
 * OAuth Device Flow for CLI authentication (RFC 8628).
 * All auth requests go through www.ayclaude.com/api/auth/*.
 */
export class CLIAuthentication {
  private apiUrl!: string;
  private deviceId!: string;
  private ready: Promise<void>;

  constructor() {
    this.ready = this.init();
  }

  private async init(): Promise<void> {
    this.apiUrl = await getApiUrl();
    this.deviceId = await getDeviceId();
  }

  private async ensureReady(): Promise<void> {
    await this.ready;
  }

  async login(): Promise<CLIToken> {
    await this.ensureReady();
    const spinner = ora('Initiating authentication...').start();

    try {
      spinner.text = 'Requesting device code...';
      const deviceCodeResponse = await axios.post(
        `${this.apiUrl}/api/auth/device-code`,
        { client_id: CLIENT_ID, scope: 'publish', device_id: this.deviceId },
        { timeout: REQUEST_TIMEOUT_MS },
      );

      const { device_code, user_code, verification_uri, verification_uri_complete, expires_in, interval } = deviceCodeResponse.data;
      spinner.succeed();

      console.log(chalk.blue('\nAuthentication Required\n'));
      console.log(chalk.white('Please visit:'), chalk.cyan(verification_uri));
      console.log(chalk.white('Enter code:'), chalk.bold.yellow(formatUserCode(String(user_code))));
      console.log(chalk.gray('Approve only if this code matches the one on the page.'));
      console.log();

      const page = verification_uri_complete ?? verification_uri;
      if (isBrowsable(page)) {
        try { await open(page); } catch { /* manual visit */ }
      }

      const pollingSpinner = ora('Waiting for authorization...').start();
      const timeout = Number(expires_in) * 1000;
      const startTime = Date.now();
      let intervalSeconds = Number.isFinite(Number(interval)) && Number(interval) >= 0 ? Number(interval) : 5;

      while (Date.now() - startTime < timeout) {
        await sleep(intervalSeconds * 1000);

        let tokenResponse: AxiosResponse;
        try {
          tokenResponse = await axios.post(
            `${this.apiUrl}/api/auth/token`,
            { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code, client_id: CLIENT_ID },
            { timeout: REQUEST_TIMEOUT_MS },
          );
        } catch (error: unknown) {
          const code = oauthErrorOf(error);
          if (code === 'authorization_pending') continue;
          if (code === 'slow_down' || (axios.isAxiosError(error) && error.response?.status === 429)) {
            intervalSeconds = nextPollInterval(intervalSeconds);
            continue;
          }
          if (code === 'expired_token') {
            pollingSpinner.fail('Authorization expired. Please try again.');
            throw new Error('Authorization expired');
          }
          if (code === 'access_denied') {
            pollingSpinner.fail('Authorization denied.');
            throw new Error('Authorization denied');
          }
          if (code) {
            pollingSpinner.fail('Authorization failed. Please try again.');
            throw new Error(`Authorization failed (${code})`);
          }
          continue; // network trouble or a 5xx: try again on the next tick
        }

        const token = toToken(tokenResponse.data, this.deviceId);
        token.userId = await this.fetchUserId(token.accessToken);
        await SecureTokenStorage.storeToken(token);
        pollingSpinner.succeed(chalk.green('Authentication successful!'));
        return token;
      }

      pollingSpinner.fail('Authorization timeout. Please try again.');
      throw new Error('Authorization timeout');
    } catch (error) {
      spinner.fail('Authentication failed');
      throw error;
    }
  }

  private async fetchUserId(accessToken: string): Promise<string> {
    try {
      const response = await axios.get(`${this.apiUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${accessToken}` },
        timeout: REQUEST_TIMEOUT_MS,
      });
      return String(response.data?.user?.id ?? '');
    } catch {
      return ''; // the user id is only for display
    }
  }

  /** Ask the server who the token belongs to. Never throws. */
  async checkSession(accessToken: string): Promise<SessionCheck> {
    await this.ensureReady();
    try {
      const response = await axios.get(`${this.apiUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${accessToken}` },
        timeout: REQUEST_TIMEOUT_MS,
      });
      const user = response.data?.user ?? {};
      return {
        status: 'ok',
        login: typeof user.github_login === 'string' ? user.github_login : null,
        email: typeof user.email === 'string' ? user.email : null,
        roles: Array.isArray(response.data?.roles) ? response.data.roles.map(String) : [],
      };
    } catch (error) {
      if (axios.isAxiosError(error) && error.response?.status === 401) return { status: 'revoked' };
      return { status: 'offline' };
    }
  }

  async refreshToken(refreshTokenStr: string): Promise<CLIToken> {
    await this.ensureReady();
    const response = await axios.post(
      `${this.apiUrl}/api/auth/token`,
      { grant_type: 'refresh_token', refresh_token: refreshTokenStr, client_id: CLIENT_ID },
      { timeout: REQUEST_TIMEOUT_MS },
    );
    const token = toToken(response.data, this.deviceId);
    token.userId = await this.fetchUserId(token.accessToken);
    await SecureTokenStorage.storeToken(token);
    return token;
  }

  /**
   * Sign out: tell the server to revoke the session, then forget the token on
   * this computer. Returns false when the server could not be reached (the local
   * token is deleted either way).
   */
  async logout(): Promise<boolean> {
    await this.ensureReady();
    const token = await SecureTokenStorage.readStored();
    let revoked = true;
    if (token?.refreshToken) {
      try {
        await axios.post(
          `${this.apiUrl}/api/auth/logout`,
          { refresh_token: token.refreshToken },
          { timeout: REQUEST_TIMEOUT_MS },
        );
      } catch {
        revoked = false;
      }
    }
    await SecureTokenStorage.deleteToken();
    if (revoked) {
      console.log(chalk.green('Logged out successfully'));
    } else {
      console.log(chalk.green('Logged out on this computer.'));
      console.log(chalk.yellow('The server could not be reached, so the session stays valid there until it expires. Run "ay-claude logout" again later, or sign out of all devices on the website.'));
    }
    return revoked;
  }

  /** A token that is good for at least a few minutes, renewed if needed, or null. */
  async getAuthenticatedToken(): Promise<CLIToken | null> {
    const token = await SecureTokenStorage.getToken();
    if (!token) return null;
    return token.expiresAt.getTime() > Date.now() ? token : null;
  }
}
