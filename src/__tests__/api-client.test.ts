import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { APIClient, getAPIClient } from '../core/api-client.js';
import { CLIError } from '../utils/errors.js';

// Read the real version so a version bump can't break this suite.
const pkg = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf-8'),
) as { version: string };

// Mock axios
vi.mock('axios', () => {
  const mockInstance = {
    get: vi.fn(),
    post: vi.fn(),
    interceptors: {
      response: { use: vi.fn() },
    },
  };
  return {
    default: {
      create: vi.fn(() => mockInstance),
      isAxiosError: vi.fn(() => false),
    },
  };
});

// Mock config to return a known URL
vi.mock('../core/config.js', () => ({
  getApiUrl: vi.fn().mockResolvedValue('https://www.ayclaude.com'),
}));

// Mock auth to return no token by default
vi.mock('../core/auth.js', () => ({
  SecureTokenStorage: {
    getToken: vi.fn().mockResolvedValue(null),
  },
}));

describe('APIClient', () => {
  let client: APIClient;

  beforeEach(() => {
    vi.clearAllMocks();
    client = new APIClient('https://api.test.com');
  });

  it('should create an instance with custom base URL', async () => {
    const axios = (await import('axios')).default;
    await (client as any).ready;
    expect(axios.create).toHaveBeenCalledWith(
      expect.objectContaining({
        baseURL: 'https://api.test.com',
        timeout: 30000,
      })
    );
  });

  it('uses the package version in the User-Agent header', async () => {
    const axios = (await import('axios')).default;
    await (client as any).ready;
    expect(axios.create).toHaveBeenCalledWith(
      expect.objectContaining({
        headers: expect.objectContaining({
          'User-Agent': `ay-claude-cli/${pkg.version}`,
        }),
      }),
    );
  });

  it('should register a response interceptor', async () => {
    await (client as any).ready;
    const interceptors = (client as any).axiosInstance.interceptors.response;
    expect(interceptors.use).toHaveBeenCalledTimes(1);
  });

  it('should fall back to config URL when no override given', async () => {
    const defaultClient = new APIClient();
    await (defaultClient as any).ready;
    const axios = (await import('axios')).default;
    expect(axios.create).toHaveBeenCalledWith(
      expect.objectContaining({
        baseURL: 'https://www.ayclaude.com',
      })
    );
  });

  it('search() should call /api/skills/search with params', async () => {
    await (client as any).ready;
    const mockGet = (client as any).axiosInstance.get;
    mockGet.mockResolvedValue({ data: { items: [], total: 0, page: 1, limit: 20 } });

    const result = await client.search('test-query', { type: 'skill', limit: 10 });

    expect(mockGet).toHaveBeenCalledWith(
      expect.stringContaining('/api/skills/search')
    );
    expect(mockGet).toHaveBeenCalledWith(
      expect.stringContaining('q=test-query')
    );
    expect(mockGet).toHaveBeenCalledWith(
      expect.stringContaining('type=skill')
    );
    expect(mockGet).toHaveBeenCalledWith(
      expect.stringContaining('limit=10')
    );
    expect(result).toEqual({ items: [], total: 0, page: 1, limit: 20 });
  });

  it('getSkill() should call correct path with encoding', async () => {
    await (client as any).ready;
    const mockGet = (client as any).axiosInstance.get;
    mockGet.mockResolvedValue({ data: { owner: 'foo', repo: 'bar' } });

    await client.getSkill('foo', 'bar');
    expect(mockGet).toHaveBeenCalledWith('/api/skills/foo/bar');

    await client.getSkill('foo', 'bar', 'my-slug');
    expect(mockGet).toHaveBeenCalledWith('/api/skills/foo/bar/my-slug');
  });

  it('downloadSkill() should request arraybuffer', async () => {
    await (client as any).ready;
    const mockGet = (client as any).axiosInstance.get;
    mockGet.mockResolvedValue({ data: Buffer.from('test') });

    const result = await client.downloadSkill('owner', 'repo');
    expect(mockGet).toHaveBeenCalledWith(
      '/api/skills/owner/repo/download',
      { responseType: 'arraybuffer' }
    );
    expect(Buffer.isBuffer(result)).toBe(true);
  });

  it('getAudit() should call /api/audit/:owner/:repo', async () => {
    await (client as any).ready;
    const mockGet = (client as any).axiosInstance.get;
    mockGet.mockResolvedValue({ data: { status: 'passed' } });

    const result = await client.getAudit('owner', 'repo');
    expect(mockGet).toHaveBeenCalledWith('/api/audit/owner/repo');
    expect(result).toEqual({ status: 'passed' });
  });

  it('requestDeviceCode() should POST to /api/auth/device-code', async () => {
    await (client as any).ready;
    const mockPost = (client as any).axiosInstance.post;
    mockPost.mockResolvedValue({
      data: {
        device_code: 'dc123',
        user_code: 'ABCD-1234',
        verification_uri: 'https://example.com/verify',
        expires_in: 900,
        interval: 5,
      },
    });

    const result = await client.requestDeviceCode('cli-id', 'device-abc');
    expect(mockPost).toHaveBeenCalledWith('/api/auth/device-code', {
      client_id: 'cli-id',
      scope: 'read:content write:skills',
      device_id: 'device-abc',
    });
    expect(result.user_code).toBe('ABCD-1234');
  });

  it('pollToken() should POST to /api/auth/token with device_code grant', async () => {
    await (client as any).ready;
    const mockPost = (client as any).axiosInstance.post;
    mockPost.mockResolvedValue({
      data: {
        access_token: 'at_123',
        expires_in: 3600,
        scope: 'read:content write:skills',
      },
    });

    const result = await client.pollToken('dc123', 'cli-id');
    expect(mockPost).toHaveBeenCalledWith('/api/auth/token', {
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      device_code: 'dc123',
      client_id: 'cli-id',
    });
    expect(result.access_token).toBe('at_123');
  });

  it('getMe() should throw CLIError when not authenticated', async () => {
    await (client as any).ready;
    try {
      await client.getMe();
      expect.fail('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(CLIError);
      expect((err as CLIError).code).toBe('ERR_AUTH');
    }
  });

  it('submitRepo() should throw CLIError when not authenticated', async () => {
    await (client as any).ready;
    try {
      await client.submitRepo('https://github.com/octo/skills');
      expect.fail('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(CLIError);
      expect((err as CLIError).code).toBe('ERR_AUTH');
    }
  });

  it('getMySkills() should throw CLIError when not authenticated', async () => {
    await (client as any).ready;
    await expect(client.getMySkills()).rejects.toMatchObject({ code: 'ERR_AUTH' });
  });

  it('submitRepo() posts only the repository address, with the token', async () => {
    const { SecureTokenStorage } = await import('../core/auth.js');
    (SecureTokenStorage.getToken as any).mockResolvedValue({
      accessToken: 'valid-token',
      expiresAt: new Date(Date.now() + 3600000),
    });
    await (client as any).ready;
    const mockPost = (client as any).axiosInstance.post;
    mockPost.mockResolvedValue({ data: { job_id: 'j1', state: 'queued', repo_url: 'https://github.com/octo/skills', commit_sha: 'a'.repeat(40), deduplicated: false } });

    const result = await client.submitRepo('https://github.com/octo/skills');
    expect(mockPost).toHaveBeenCalledWith(
      '/api/skills/submit',
      { repo_url: 'https://github.com/octo/skills' },
      { headers: { Authorization: 'Bearer valid-token' } },
    );
    expect(result.job_id).toBe('j1');
  });

  it('getMySkills() reads /api/me/skills with the token', async () => {
    const { SecureTokenStorage } = await import('../core/auth.js');
    (SecureTokenStorage.getToken as any).mockResolvedValue({
      accessToken: 'valid-token',
      expiresAt: new Date(Date.now() + 3600000),
    });
    await (client as any).ready;
    const mockGet = (client as any).axiosInstance.get;
    mockGet.mockResolvedValue({ data: { submissions: [] } });

    expect(await client.getMySkills()).toEqual({ submissions: [] });
    expect(mockGet).toHaveBeenCalledWith('/api/me/skills', { headers: { Authorization: 'Bearer valid-token' } });
  });

  it('getMe() should include auth header when token exists', async () => {
    const { SecureTokenStorage } = await import('../core/auth.js');
    (SecureTokenStorage.getToken as any).mockResolvedValue({
      accessToken: 'valid-token',
      expiresAt: new Date(Date.now() + 3600000),
    });

    await (client as any).ready;
    const mockGet = (client as any).axiosInstance.get;
    mockGet.mockResolvedValue({ data: { id: 'u1', email: 'test@test.com' } });

    const result = await client.getMe();
    expect(mockGet).toHaveBeenCalledWith('/api/user/me', {
      headers: { Authorization: 'Bearer valid-token' },
    });
    expect(result.id).toBe('u1');
  });
});

describe('getAPIClient', () => {
  it('should return singleton by default', () => {
    const client1 = getAPIClient();
    const client2 = getAPIClient();
    expect(client1).toBe(client2);
  });

  it('should create new instance when baseURL provided', () => {
    const client1 = getAPIClient();
    const client2 = getAPIClient('https://other.com');
    expect(client1).not.toBe(client2);
  });
});
