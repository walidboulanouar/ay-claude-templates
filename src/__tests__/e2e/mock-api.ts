/**
 * Local mock of www.ayclaude.com for e2e tests (C03).
 *
 * Serves the REAL wire contract over real HTTP (node http server on an
 * ephemeral port — no network, no external services):
 *
 *   GET /api/audit/:owner/:repo                  → { skills: [{ slug: owner/repo/slug }] }
 *   GET /api/skills/:owner/:repo/:slug           → SkillMetadata JSON
 *   GET /api/skills/:owner/:repo/:slug/download  → snapshot envelope JSON
 *       { files: [{ path, contents }], hash, sha256, commit_sha }
 *
 * `sha256` is computed exactly like the platform does at publish time:
 * sha256(JSON.stringify({ files })). Failure variants (tampered sha,
 * malicious paths, 500, 429, socket cut) are configured per test via
 * `downloadHandler`.
 */
import { createHash } from 'crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'http';
import type { AddressInfo } from 'net';
import { canonicalJson, type SignedManifestEntry } from '../../core/manifest.js';
import { TEST_KEY_ID, signWithTestKey } from '../manifest-fixtures.js';

export type SnapshotFile = { path: string; contents: string };

export interface SnapshotEnvelope {
  files: SnapshotFile[];
  hash: string;
  sha256: string | null;
  commit_sha: string;
  /** Signed manifest entry. Added by the server from the fixture's `manifest`, never set here. */
  manifest?: SignedManifestEntry;
}

/** A 40 character commit for a fixture version, like a real git commit. */
export function commitFor(version: string): string {
  return createHash('sha1').update(`commit-${version}`).digest('hex');
}

export const APPROVED_AT = '2026-12-01T00:00:00.000Z';

/** A manifest entry signed with the throwaway test key. */
export function signedEntry(parts: { owner: string; repo: string; slug: string; commit: string; sha256: string; license?: string | null; approved_at?: string }): SignedManifestEntry {
  const payload = {
    owner: parts.owner,
    repo: parts.repo,
    slug: parts.slug,
    commit: parts.commit,
    sha256: parts.sha256,
    license: parts.license ?? null,
    approved_at: parts.approved_at ?? APPROVED_AT,
  };
  return { ...payload, key_id: TEST_KEY_ID, signature: signWithTestKey(canonicalJson(payload)) };
}

/** Build a valid envelope with a correct sha256 — same formula as the platform. */
export function envelopeFor(
  files: SnapshotFile[],
  overrides: Partial<SnapshotEnvelope> = {},
): SnapshotEnvelope {
  return {
    files,
    hash: 'logical-hash',
    sha256: createHash('sha256').update(JSON.stringify({ files })).digest('hex'),
    commit_sha: commitFor('0.0.0'),
    ...overrides,
  };
}

export interface SkillFixture {
  metadata: Record<string, unknown>;
  envelope: SnapshotEnvelope;
  /**
   * What the server signed for this skill: made when the fixture is created, from
   * the original files. Replacing `envelope` afterwards leaves it as it was, which
   * is what a tampered download against a genuine manifest looks like.
   * `null`: the skill is not in the signed manifest.
   * Left out (`undefined`): the mock signs the envelope as it is when it serves it,
   * with the throwaway test key, so a fixture written by hand installs the way an
   * approved skill does. The CLI still checks the signature, so this never lets an
   * unsigned entry through.
   */
  manifest?: SignedManifestEntry | null;
  /** Put the entry in the download envelope (default) or leave it for GET /api/releases only. */
  manifestIn?: 'envelope' | 'releases' | 'nowhere';
}

export function skillFixture(
  version: string,
  files: SnapshotFile[],
  who: { owner?: string; repo?: string; slug?: string; license?: string | null } = {},
): SkillFixture {
  const owner = who.owner ?? 'octo';
  const repo = who.repo ?? 'repo';
  const slug = who.slug ?? 'my-skill';
  const envelope = envelopeFor(files, { commit_sha: commitFor(version) });
  return {
    manifest: signedEntry({ owner, repo, slug, commit: commitFor(version), sha256: envelope.sha256 as string, license: who.license }),
    metadata: {
      owner,
      repo,
      slug,
      name: 'My Skill',
      description: 'e2e fixture skill',
      version,
      commit_sha: commitFor(version),
      snapshot_url: '',
      integrity_hash: '',
      audit_status: 'passed',
    },
    envelope,
  };
}

/** The manifest entry for a fixture: its own, or one signed now from its envelope. */
function manifestOf(key: string, fixture: SkillFixture): SignedManifestEntry | null {
  if (fixture.manifest !== undefined) return fixture.manifest;
  const [owner, repo, slug] = key.split('/');
  const { commit_sha: commit, sha256 } = fixture.envelope;
  if (!owner || !repo || !slug || !commit || !sha256) return null;
  return signedEntry({ owner, repo, slug, commit, sha256 });
}

export type DownloadHandler = (req: IncomingMessage, res: ServerResponse, key: string) => void;

export interface MockApi {
  url: string;
  server: Server;
  /** Fixtures keyed by `owner/repo/slug`. */
  skills: Map<string, SkillFixture>;
  /** When set, takes over ALL /download responses (failure variants). */
  downloadHandler: DownloadHandler | null;
  /** Every request seen, as `METHOD /path`. */
  requests: string[];
  /** Body served at GET /api/revocations. Null answers 404 (the route is not live yet). */
  revocations: unknown;
  /** Body served at GET /api/ioc-rules. Null answers 404. */
  iocRules: unknown;
  /** Body served at GET /api/releases. Null builds it from the fixtures. */
  releases: unknown;
  /** When set, /api/revocations and /api/ioc-rules answer with this status instead. */
  remoteStatus: number | null;
  /** Packs served at GET /api/packs/:id, keyed by id. */
  packs: Map<string, unknown>;
  reset(): void;
  close(): Promise<void>;
}

export async function startMockApi(): Promise<MockApi> {
  const api: MockApi = {
    url: '',
    server: undefined as unknown as Server,
    skills: new Map(),
    downloadHandler: null,
    requests: [],
    revocations: null,
    iocRules: null,
    releases: null,
    remoteStatus: null,
    packs: new Map(),
    reset() {
      api.packs.clear();
      api.skills.clear();
      api.downloadHandler = null;
      api.requests = [];
      api.revocations = null;
      api.iocRules = null;
      api.releases = null;
      api.remoteStatus = null;
    },
    close() {
      return new Promise<void>((resolve, reject) => {
        api.server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };

  const server = createServer((req, res) => {
    api.requests.push(`${req.method} ${req.url}`);
    const pathname = new URL(req.url || '/', 'http://localhost').pathname;
    const parts = pathname.split('/').filter(Boolean);

    const sendJson = (status: number, body: unknown) => {
      res.statusCode = status;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(body));
    };

    // GET /api/audit/:owner/:repo lists every skill indexed for a repo.
    if (parts[0] === 'api' && parts[1] === 'audit' && parts.length === 4) {
      const prefix = `${parts[2]}/${parts[3]}/`;
      const skills = [...api.skills.keys()]
        .filter((key) => key.startsWith(prefix))
        .map((key, i) => ({ id: `id-${i}`, slug: key, audits: [] }));
      if (skills.length === 0) {
        return sendJson(404, { error: { code: 'SKILLS_NOT_FOUND', message: 'No skills found for this repository' } });
      }
      return sendJson(200, { owner: parts[2], repo: parts[3], skills });
    }

    // GET /api/revocations and /api/ioc-rules: public lists, fetched whole.
    if (parts[0] === 'api' && parts.length === 2 && (parts[1] === 'revocations' || parts[1] === 'ioc-rules')) {
      if (api.remoteStatus !== null) return sendJson(api.remoteStatus, { error: { code: 'FAILED', message: 'mock failure' } });
      const body = parts[1] === 'revocations' ? api.revocations : api.iocRules;
      if (body === null) return sendJson(404, { error: { code: 'NOT_FOUND', message: 'Not found' } });
      return sendJson(200, body);
    }

    // GET /api/releases: the signed list, one entry per skill that has a manifest entry.
    if (parts[0] === 'api' && parts.length === 2 && parts[1] === 'releases') {
      if (api.releases !== null) return sendJson(200, api.releases);
      const list = [...api.skills.entries()]
        .filter(([, f]) => f.manifestIn !== 'nowhere')
        .flatMap(([key, f]) => {
          const entry = manifestOf(key, f);
          return entry ? [{ ...entry, commit_sha: entry.commit }] : [];
        });
      return sendJson(200, list);
    }

    // GET /api/packs/:id: a pack and its pinned skills.
    if (parts[0] === 'api' && parts[1] === 'packs' && parts.length === 3) {
      const pack = api.packs.get(parts[2]);
      return pack ? sendJson(200, pack) : sendJson(404, { error: { code: 'PACK_NOT_FOUND', message: 'No such pack' } });
    }

    if (parts[0] !== 'api' || parts[1] !== 'skills') {
      return sendJson(404, { message: 'Not found' });
    }

    const isDownload = parts[parts.length - 1] === 'download';
    const key = (isDownload ? parts.slice(2, -1) : parts.slice(2)).join('/');

    if (isDownload && api.downloadHandler) {
      return api.downloadHandler(req, res, key);
    }

    const skill = api.skills.get(key);
    if (!skill) {
      return sendJson(404, { message: 'Skill not found. Check the owner/repo name.' });
    }

    if (!isDownload) return sendJson(200, skill.metadata);
    const entry = manifestOf(key, skill);
    const inEnvelope = entry && (skill.manifestIn ?? 'envelope') === 'envelope';
    return sendJson(200, inEnvelope ? { ...skill.envelope, manifest: entry } : skill.envelope);
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  api.server = server;
  api.url = `http://127.0.0.1:${port}`;
  return api;
}
