import axios, { AxiosInstance } from 'axios';
import { readFileSync } from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
import { getApiUrl } from './config.js';
import { SecureTokenStorage } from './auth.js';
import { verifySnapshotSha256, type SnapshotDownloadPayload } from './integrity.js';
import type { PublishSubmission } from './publish.js';
import { CLIError, mapAxiosError } from '../utils/errors.js';

function getPackageVersion(): string {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const packageJsonPath = resolve(here, '../../package.json');
    const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf-8')) as { version?: string };
    return packageJson.version || 'unknown';
  } catch {
    return 'unknown';
  }
}

export interface ContentItem {
  id: string;
  name: string;
  slug: string;
  description: string;
  type: 'skill' | 'agent' | 'command' | 'hook' | 'plugin' | 'mcp' | 'settings';
  category: string;
  tags: string[];
  downloads: number;
  upvotes: number;
  version?: string;
  author?: {
    id: string;
    name: string;
  };
  repo_url?: string;
  commit_sha?: string;
  snapshot_url?: string;
  integrity_hash?: string;
}

export interface SearchResult {
  items: ContentItem[];
  total: number;
  page: number;
  limit: number;
}

export interface SkillMetadata {
  owner: string;
  repo: string;
  slug: string;
  name: string;
  description: string;
  version: string;
  commit_sha: string;
  snapshot_url: string;
  integrity_hash: string;
  audit_status: string;
}

export interface DownloadInfo {
  url: string;
  version: string;
  size: number;
  integrityHash: string;
}

/**
 * API client for AY Claude Platform.
 * Talks ONLY to https://www.ayclaude.com. It holds no database credentials and no other secrets.
 */
export class APIClient {
  private axiosInstance!: AxiosInstance;
  private baseURL!: string;
  private ready: Promise<void>;

  constructor(baseURL?: string) {
    this.ready = this.init(baseURL);
  }

  private async init(overrideURL?: string): Promise<void> {
    this.baseURL = overrideURL || await getApiUrl();
    this.axiosInstance = axios.create({
      baseURL: this.baseURL,
      timeout: 30000,
      headers: {
        'User-Agent': `ay-claude-cli/${getPackageVersion()}`,
        'Content-Type': 'application/json',
      },
    });

    // Convert axios errors to CLIError
    this.axiosInstance.interceptors.response.use(
      (response) => response,
      (error) => Promise.reject(mapAxiosError(error)),
    );
  }

  private async ensureReady(): Promise<void> {
    await this.ready;
  }

  private async getAuthHeaders(): Promise<Record<string, string>> {
    const token = await SecureTokenStorage.getToken();
    if (token && token.expiresAt.getTime() > Date.now()) {
      return { Authorization: `Bearer ${token.accessToken}` };
    }
    return {};
  }

  private async requireAuth(): Promise<Record<string, string>> {
    const headers = await this.getAuthHeaders();
    if (!headers.Authorization) {
      throw new CLIError(
        'Authentication required. Run "ay-claude login" first.',
        'ERR_AUTH',
        1,
        'Your token may have expired. Log in again with: ay-claude login',
      );
    }
    return headers;
  }

  // --- Public (no auth) endpoints ---

  async search(query: string, options?: {
    type?: string;
    category?: string;
    sort?: string;
    limit?: number;
    offset?: number;
  }): Promise<SearchResult> {
    await this.ensureReady();
    const params = new URLSearchParams({ q: query });
    if (options?.type) params.set('type', options.type);
    if (options?.category) params.set('category', options.category);
    if (options?.sort) params.set('sort', options.sort);
    if (options?.limit) params.set('limit', options.limit.toString());
    if (options?.offset) params.set('offset', options.offset.toString());

    const response = await this.axiosInstance.get(`/api/skills/search?${params}`);
    return response.data;
  }

  async getSkill(owner: string, repo: string, slug?: string): Promise<SkillMetadata> {
    await this.ensureReady();
    const path = slug
      ? `/api/skills/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(slug)}`
      : `/api/skills/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
    const response = await this.axiosInstance.get(path);
    return response.data;
  }

  async downloadSkill(owner: string, repo: string, slug?: string): Promise<Buffer> {
    await this.ensureReady();
    const path = slug
      ? `/api/skills/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(slug)}/download`
      : `/api/skills/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/download`;
    const response = await this.axiosInstance.get(path, { responseType: 'arraybuffer' });
    const buffer = Buffer.from(response.data);

    // S09: verify the download against the server-published snapshot SHA-256
    // before handing bytes to the installer. Mismatch → throws ERR_INTEGRITY
    // (install aborts, nothing is written). Old snapshots without a SHA are
    // allowed through with a notice — never hard-fail on missing SHA.
    let payload: SnapshotDownloadPayload | null = null;
    try {
      const parsed = JSON.parse(buffer.toString('utf-8'));
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.files)) {
        payload = parsed as SnapshotDownloadPayload;
      }
    } catch {
      // Not a JSON snapshot payload (e.g. raw archive) — nothing to verify here.
    }

    if (payload) {
      const result = verifySnapshotSha256(payload);
      if (result === 'skipped') {
        console.error(
          'notice: this snapshot was published before integrity SHAs existed; ' +
          'installing without SHA-256 verification.',
        );
      }
    }

    return buffer;
  }

  async getAudit(owner: string, repo: string): Promise<any> {
    await this.ensureReady();
    const response = await this.axiosInstance.get(
      `/api/audit/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`
    );
    return response.data;
  }

  /** The signed release list. Public, no auth. Each entry carries its signature and key id. */
  async getReleases(): Promise<unknown> {
    await this.ensureReady();
    const response = await this.axiosInstance.get('/api/releases', { timeout: 15000 });
    return response.data;
  }

  /** A pack and its pinned skills (`ayclaude add <pack link>`). Public, no auth. */
  async getPack(id: string): Promise<unknown> {
    await this.ensureReady();
    const response = await this.axiosInstance.get(`/api/packs/${encodeURIComponent(id)}`);
    return response.data;
  }

  /** Full revocation list. Public, no auth, and the request carries no skill names. */
  async getRevocations(): Promise<unknown> {
    await this.ensureReady();
    const response = await this.axiosInstance.get('/api/revocations', { timeout: 10000 });
    return response.data;
  }

  /** Extra known-bad file rules. Public, no auth. */
  async getIocRules(): Promise<unknown> {
    await this.ensureReady();
    const response = await this.axiosInstance.get('/api/ioc-rules', { timeout: 10000 });
    return response.data;
  }

  // --- Auth endpoints (no bearer needed) ---

  async requestDeviceCode(clientId: string, deviceId: string): Promise<{
    device_code: string;
    user_code: string;
    verification_uri: string;
    expires_in: number;
    interval: number;
  }> {
    await this.ensureReady();
    const response = await this.axiosInstance.post('/api/auth/device-code', {
      client_id: clientId,
      scope: 'read:content write:skills',
      device_id: deviceId,
    });
    return response.data;
  }

  async pollToken(deviceCode: string, clientId: string): Promise<{
    access_token: string;
    refresh_token?: string;
    expires_in: number;
    scope: string;
  }> {
    await this.ensureReady();
    const response = await this.axiosInstance.post('/api/auth/token', {
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      device_code: deviceCode,
      client_id: clientId,
    });
    return response.data;
  }

  async refreshToken(refreshToken: string, clientId: string): Promise<{
    access_token: string;
    refresh_token?: string;
    expires_in: number;
    scope: string;
  }> {
    await this.ensureReady();
    const response = await this.axiosInstance.post('/api/auth/token', {
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: clientId,
    });
    return response.data;
  }

  // --- Authenticated endpoints ---

  async getMe(): Promise<{ id: string; email: string; name?: string }> {
    await this.ensureReady();
    const headers = await this.requireAuth();
    const response = await this.axiosInstance.get('/api/user/me', { headers });
    return response.data;
  }

  /**
   * Queue a GitHub repository for audit. The server audits the exact commit at
   * the head of the default branch. Answers 202 with the job id.
   */
  async submitRepo(repoUrl: string): Promise<{
    job_id: string;
    state: string;
    repo_url: string;
    commit_sha: string;
    deduplicated: boolean;
  }> {
    await this.ensureReady();
    const headers = await this.requireAuth();
    const response = await this.axiosInstance.post('/api/skills/submit', { repo_url: repoUrl }, { headers });
    return response.data;
  }

  /** The signed-in author's submissions, with audit findings and review status. */
  async getMySkills(): Promise<{ submissions: PublishSubmission[] }> {
    await this.ensureReady();
    const headers = await this.requireAuth();
    const response = await this.axiosInstance.get('/api/me/skills', { headers });
    return response.data;
  }

  get client(): AxiosInstance {
    return this.axiosInstance;
  }
}

let _defaultClient: APIClient | null = null;

export function getAPIClient(baseURL?: string): APIClient {
  if (!_defaultClient || baseURL) {
    _defaultClient = new APIClient(baseURL);
  }
  return _defaultClient;
}
