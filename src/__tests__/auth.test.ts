import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import { rmSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';

// The token store and the config live under the home directory, so point it at
// a scratch one before the module is loaded.
const { home } = await vi.hoisted(async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  return { home: fs.mkdtempSync(path.join(os.tmpdir(), 'ayc-cli-auth-')) };
});
vi.mock('os', async (importOriginal) => ({ ...(await importOriginal<typeof import('os')>()), homedir: () => home }));

vi.mock('keytar', () => ({
  default: {
    setPassword: async () => {
      throw new Error('no keychain in tests');
    },
    getPassword: async () => {
      throw new Error('no keychain in tests');
    },
    deletePassword: async () => {
      throw new Error('no keychain in tests');
    },
  },
}));
vi.mock('open', () => ({ default: vi.fn(async () => undefined) }));
vi.mock('ora', () => {
  const spinner = { text: '', start: () => spinner, succeed: () => spinner, fail: () => spinner };
  return { default: () => spinner };
});

const open = (await import('open')).default as unknown as ReturnType<typeof vi.fn>;
const { CLIAuthentication, SecureTokenStorage, formatUserCode, nextPollInterval, REFRESH_BUFFER_MS } = await import('../core/auth.js');

interface Seen {
  method: string;
  url: string;
  body: any;
}

describe('CLI sign-in against the account API', () => {
  let server: http.Server;
  let seen: Seen[];
  let answer: (req: Seen, res: http.ServerResponse) => void;
  const send = (res: http.ServerResponse, status: number, body: unknown) => {
    res.statusCode = status;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(body));
  };

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf-8');
        const entry: Seen = { method: req.method ?? '', url: req.url ?? '', body: raw ? JSON.parse(raw) : undefined };
        seen.push(entry);
        answer(entry, res);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    process.env.AY_CLAUDE_API_URL = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });

  afterAll(async () => {
    delete process.env.AY_CLAUDE_API_URL;
    await new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
    rmSync(home, { recursive: true, force: true });
  });

  beforeEach(async () => {
    seen = [];
    answer = (_req, res) => send(res, 404, {});
    open.mockClear();
    await SecureTokenStorage.deleteToken();
  });

  const tokenReply = (extra: Record<string, unknown> = {}) => ({
    access_token: 'access-1',
    token_type: 'Bearer',
    expires_in: 900,
    refresh_token: 'refresh-1',
    scope: 'publish',
    ...extra,
  });

  const deviceCodeReply = (extra: Record<string, unknown> = {}) => ({
    device_code: 'dc-secret',
    user_code: 'ABCD2345',
    verification_uri: 'https://www.ayclaude.com/auth/device',
    verification_uri_complete: 'https://www.ayclaude.com/auth/device?user_code=ABCD2345',
    expires_in: 600,
    interval: 0,
    ...extra,
  });

  async function storeToken(overrides: Record<string, unknown> = {}) {
    await SecureTokenStorage.storeToken({
      accessToken: 'old-access',
      refreshToken: 'old-refresh',
      expiresAt: new Date(Date.now() + 60_000),
      scopes: ['publish'],
      userId: 'user-1',
      deviceId: 'dev-1',
      ...overrides,
    } as any);
  }

  describe('login', () => {
    it('asks for a device code, waits through authorization_pending, then stores the tokens', async () => {
      let polls = 0;
      answer = (req, res) => {
        if (req.url === '/api/auth/device-code') return send(res, 200, deviceCodeReply());
        if (req.url === '/api/auth/token') {
          return ++polls < 3 ? send(res, 400, { error: 'authorization_pending' }) : send(res, 200, tokenReply());
        }
        if (req.url === '/api/auth/me') return send(res, 200, { user: { id: 'user-42', github_login: 'octo' } });
        send(res, 404, {});
      };
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});

      const token = await new CLIAuthentication().login();

      expect(token).toMatchObject({ accessToken: 'access-1', refreshToken: 'refresh-1', scopes: ['publish'], userId: 'user-42' });
      expect(token.expiresAt.getTime()).toBeGreaterThan(Date.now() + 14 * 60_000);
      expect(polls).toBe(3);

      const start = seen.find((r) => r.url === '/api/auth/device-code')!;
      expect(start.method).toBe('POST');
      expect(start.body).toMatchObject({ client_id: 'ay-claude-cli', scope: 'publish' });
      expect(start.body.device_id).toMatch(/^[0-9a-f]{16}$/);
      const poll = seen.find((r) => r.url === '/api/auth/token')!;
      expect(poll.body).toEqual({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: 'dc-secret', client_id: 'ay-claude-cli' });
      expect(seen.find((r) => r.url === '/api/auth/me')).toBeTruthy();

      // The person sees the code and the browser opens on the page with the code filled in.
      const shown = log.mock.calls.map((call) => call.join(' ')).join('\n');
      expect(shown).toContain('ABCD-2345');
      expect(shown).not.toContain('dc-secret');
      expect(open).toHaveBeenCalledWith('https://www.ayclaude.com/auth/device?user_code=ABCD2345');
      log.mockRestore();

      expect(await SecureTokenStorage.readStored()).toMatchObject({ accessToken: 'access-1', refreshToken: 'refresh-1', userId: 'user-42' });
    });

    it('keeps the stored token private to the owner and free of any Supabase address or key', async () => {
      answer = (req, res) => {
        if (req.url === '/api/auth/device-code') return send(res, 200, deviceCodeReply());
        if (req.url === '/api/auth/token') return send(res, 200, tokenReply());
        send(res, 200, { user: { id: 'u' } });
      };
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      await new CLIAuthentication().login();
      log.mockRestore();

      const file = join(home, '.ay-claude', 'token.enc');
      expect(existsSync(file)).toBe(true);
      if (process.platform !== 'win32') expect(statSync(file).mode & 0o077).toBe(0);
      expect(JSON.stringify(await SecureTokenStorage.readStored()).toLowerCase()).not.toContain('supabase');
      expect(JSON.stringify(seen).toLowerCase()).not.toContain('supabase');
    });

    it.each([
      ['expired_token', /Authorization expired/],
      ['access_denied', /Authorization denied/],
      ['invalid_grant', /Authorization failed \(invalid_grant\)/],
    ])('stops on %s', async (error, message) => {
      answer = (req, res) => {
        if (req.url === '/api/auth/device-code') return send(res, 200, deviceCodeReply());
        send(res, 400, { error });
      };
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      await expect(new CLIAuthentication().login()).rejects.toThrow(message);
      log.mockRestore();
      expect(await SecureTokenStorage.readStored()).toBeNull();
    });

    it('keeps polling through server errors', async () => {
      let polls = 0;
      answer = (req, res) => {
        if (req.url === '/api/auth/device-code') return send(res, 200, deviceCodeReply());
        if (req.url === '/api/auth/token') return ++polls < 3 ? send(res, 503, { error: { code: 'DOWN' } }) : send(res, 200, tokenReply());
        send(res, 200, { user: { id: 'u' } });
      };
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      const token = await new CLIAuthentication().login();
      log.mockRestore();
      expect(token.accessToken).toBe('access-1');
      expect(polls).toBe(3);
    });

    it('does not open a page that is not http or https', async () => {
      answer = (req, res) => {
        if (req.url === '/api/auth/device-code') {
          return send(res, 200, deviceCodeReply({ verification_uri: 'file:///etc/passwd', verification_uri_complete: 'javascript:alert(1)' }));
        }
        if (req.url === '/api/auth/token') return send(res, 200, tokenReply());
        send(res, 200, { user: { id: 'u' } });
      };
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      await new CLIAuthentication().login();
      log.mockRestore();
      expect(open).not.toHaveBeenCalled();
    });

    it('slows down by 5 seconds each time the server says slow_down', () => {
      expect(nextPollInterval(5)).toBe(10);
      expect(nextPollInterval(0)).toBe(5);
    });

    it('formats user codes for reading', () => {
      expect(formatUserCode('ABCD2345')).toBe('ABCD-2345');
      expect(formatUserCode('SHORT')).toBe('SHORT');
    });
  });

  describe('renewing the token', () => {
    it('does not call the server while the token has plenty of time left', async () => {
      await storeToken({ expiresAt: new Date(Date.now() + REFRESH_BUFFER_MS + 120_000) });
      const token = await SecureTokenStorage.getToken();
      expect(token?.accessToken).toBe('old-access');
      expect(seen).toHaveLength(0);
    });

    it('swaps the refresh token for new tokens when under 5 minutes are left, and keeps the user id', async () => {
      answer = (_req, res) => send(res, 200, tokenReply({ access_token: 'access-2', refresh_token: 'refresh-2' }));
      await storeToken();
      const token = await SecureTokenStorage.getToken();
      expect(token).toMatchObject({ accessToken: 'access-2', refreshToken: 'refresh-2', userId: 'user-1', deviceId: 'dev-1' });
      expect(seen).toHaveLength(1);
      expect(seen[0].body).toEqual({ grant_type: 'refresh_token', refresh_token: 'old-refresh', client_id: 'ay-claude-cli' });
      expect(await SecureTokenStorage.readStored()).toMatchObject({ accessToken: 'access-2', refreshToken: 'refresh-2' });
      expect(await SecureTokenStorage.isTokenValid()).toBe(true);
    });

    it('renews an expired token the same way', async () => {
      answer = (_req, res) => send(res, 200, tokenReply({ access_token: 'access-3' }));
      await storeToken({ expiresAt: new Date(Date.now() - 3_600_000) });
      expect((await SecureTokenStorage.getToken())?.accessToken).toBe('access-3');
    });

    it('sends one refresh when several callers ask at once (a second use would look like theft)', async () => {
      answer = (_req, res) => setTimeout(() => send(res, 200, tokenReply({ access_token: 'access-4', refresh_token: 'refresh-4' })), 50);
      await storeToken();
      const results = await Promise.all(Array.from({ length: 6 }, () => SecureTokenStorage.getToken()));
      expect(seen.filter((r) => r.url === '/api/auth/token')).toHaveLength(1);
      expect(new Set(results.map((t) => t?.accessToken))).toEqual(new Set(['access-4']));
    });

    it('signs out locally when the server says the refresh token is no good', async () => {
      answer = (_req, res) => send(res, 400, { error: 'invalid_grant', error_description: 'Refresh token was already used. Sign in again.' });
      await storeToken();
      expect(await SecureTokenStorage.getToken()).toBeNull();
      expect(await SecureTokenStorage.readStored()).toBeNull();
    });

    it('also signs out when the account is suspended', async () => {
      answer = (_req, res) => send(res, 400, { error: 'access_denied' });
      await storeToken();
      expect(await SecureTokenStorage.getToken()).toBeNull();
      expect(await SecureTokenStorage.readStored()).toBeNull();
    });

    it('stays signed in when the server cannot be reached or fails', async () => {
      answer = (_req, res) => send(res, 503, { error: { code: 'DOWN' } });
      await storeToken();
      const token = await SecureTokenStorage.getToken();
      expect(token?.accessToken).toBe('old-access');
      expect(await SecureTokenStorage.readStored()).toMatchObject({ refreshToken: 'old-refresh' });
    });

    it('returns an expiring token as is when there is no refresh token', async () => {
      await storeToken({ refreshToken: undefined });
      expect((await SecureTokenStorage.getToken())?.accessToken).toBe('old-access');
      expect(seen).toHaveLength(0);
    });

    it('getAuthenticatedToken gives a usable token or null', async () => {
      answer = (_req, res) => send(res, 200, tokenReply({ access_token: 'access-5' }));
      await storeToken();
      expect((await new CLIAuthentication().getAuthenticatedToken())?.accessToken).toBe('access-5');
      await SecureTokenStorage.deleteToken();
      expect(await new CLIAuthentication().getAuthenticatedToken()).toBeNull();
    });
  });

  describe('logout and session checks', () => {
    it('revokes the session on the server with the refresh token, then forgets the token', async () => {
      answer = (_req, res) => send(res, 200, { ok: true, revoked: 1 });
      await storeToken();
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      expect(await new CLIAuthentication().logout()).toBe(true);
      log.mockRestore();
      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatchObject({ method: 'POST', url: '/api/auth/logout', body: { refresh_token: 'old-refresh' } });
      expect(await SecureTokenStorage.readStored()).toBeNull();
    });

    it('forgets the token even when the server cannot be reached, and says so', async () => {
      answer = (_req, res) => send(res, 500, {});
      await storeToken();
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      expect(await new CLIAuthentication().logout()).toBe(false);
      const shown = log.mock.calls.map((call) => call.join(' ')).join('\n');
      log.mockRestore();
      expect(shown).toContain('could not be reached');
      expect(await SecureTokenStorage.readStored()).toBeNull();
    });

    it('logging out when nobody is signed in is harmless', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      expect(await new CLIAuthentication().logout()).toBe(true);
      log.mockRestore();
      expect(seen).toHaveLength(0);
    });

    it('checkSession reports the account, a revoked session, or no connection', async () => {
      const auth = new CLIAuthentication();
      answer = (_req, res) => send(res, 200, { user: { id: 'u', github_login: 'octo', email: 'o@example.com' }, roles: ['user'] });
      expect(await auth.checkSession('access-1')).toEqual({ status: 'ok', login: 'octo', email: 'o@example.com', roles: ['user'] });
      expect(seen[0].url).toBe('/api/auth/me');
      answer = (_req, res) => send(res, 401, { error: { code: 'UNAUTHORIZED' } });
      expect(await auth.checkSession('access-1')).toEqual({ status: 'revoked' });
      answer = (_req, res) => send(res, 503, {});
      expect(await auth.checkSession('access-1')).toEqual({ status: 'offline' });
    });
  });
});
