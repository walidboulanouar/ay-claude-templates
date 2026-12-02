import { getAPIClient, type SkillMetadata } from './api-client.js';
import { sha256Hex, type SnapshotDownloadPayload } from './integrity.js';
import { parseManifestEntry, verifyDownloadAgainstManifest, type SignedManifestEntry } from './manifest.js';
import { CLIError } from '../utils/errors.js';

export const MAX_PATH_DEPTH = 3;

export interface ParsedRef {
  type: 'remote' | 'local';
  owner?: string;
  repo?: string;
  slug?: string;
  version?: string;
  localPath?: string;
}

/** Parse `owner/repo`, `owner/repo@skill`, `owner/repo@skill#version` or a local path. */
export function parseSkillRef(ref: string, resolveLocal: (p: string) => string): ParsedRef {
  if (ref.startsWith('./') || ref.startsWith('/') || ref.startsWith('../')) {
    return { type: 'local', localPath: resolveLocal(ref) };
  }

  let version: string | undefined;
  let slug: string | undefined;
  let rest = ref;

  const hashIdx = rest.indexOf('#');
  if (hashIdx !== -1) {
    version = rest.slice(hashIdx + 1);
    rest = rest.slice(0, hashIdx);
  }

  const atIdx = rest.indexOf('@');
  if (atIdx !== -1) {
    slug = rest.slice(atIdx + 1);
    rest = rest.slice(0, atIdx);
  }

  const parts = rest.split('/');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new CLIError(
      `Invalid skill reference: "${ref}".`,
      'ERR_USAGE',
      1,
      'Expected owner/repo, owner/repo@skill, or ./local/path',
    );
  }

  return { type: 'remote', owner: parts[0], repo: parts[1], slug: slug || undefined, version };
}

export function sanitizeName(name: string): string {
  const sanitized = name.replace(/[^a-zA-Z0-9_-]/g, '-');
  if (sanitized.includes('..') || sanitized.includes('/')) {
    throw new CLIError(`Invalid skill name: "${name}".`, 'ERR_USAGE');
  }
  return sanitized;
}

/**
 * Same spirit as the crawler's zip validation (crawler/src/zip-audit.ts):
 * reject absolute paths, Windows drive prefixes, and any `..` segment.
 */
function hasUnsafePath(name: string): boolean {
  const normalized = name.replace(/\\/g, '/');
  if (normalized.length === 0) return true;
  if (normalized.startsWith('/')) return true;
  if (/^[A-Za-z]:/.test(normalized)) return true; // windows drive prefix
  return normalized.split('/').some((segment) => segment === '..');
}

/**
 * Parse the JSON envelope served by GET /api/skills/.../download:
 * `{ files: [{ path, contents }], hash, sha256, commit_sha }`.
 * Integrity (sha256) is already verified by APIClient.downloadSkill()
 * before this runs. This only validates shape and path safety.
 */
export function parseSnapshotEnvelope(buffer: Buffer): Array<{ path: string; contents: string }> {
  let payload: SnapshotDownloadPayload;
  try {
    payload = JSON.parse(buffer.toString('utf-8'));
  } catch {
    throw new CLIError(
      'Downloaded snapshot is not valid JSON.',
      'ERR_FORMAT',
      1,
      'The API returns a JSON envelope { files, hash, sha256, commit_sha }. Try again or update the CLI.',
    );
  }

  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.files)) {
    throw new CLIError(
      'Downloaded snapshot is malformed: expected a files array.',
      'ERR_FORMAT',
      1,
      'The API returns a JSON envelope { files, hash, sha256, commit_sha }. Try again or update the CLI.',
    );
  }

  for (const file of payload.files) {
    if (!file || typeof file.path !== 'string' || typeof file.contents !== 'string') {
      throw new CLIError(
        'Downloaded snapshot is malformed: each file needs a string path and contents.',
        'ERR_FORMAT',
      );
    }
    if (hasUnsafePath(file.path)) {
      throw new CLIError(
        `Unsafe path in snapshot (absolute or '..' segment): ${file.path}`,
        'ERR_SECURITY',
      );
    }
    const depth = file.path.replace(/\\/g, '/').split('/').filter(Boolean).length;
    if (depth > MAX_PATH_DEPTH) {
      throw new CLIError(`Path too deep (max ${MAX_PATH_DEPTH} levels): ${file.path}`, 'ERR_SECURITY');
    }
  }

  return payload.files;
}

export interface SnapshotBundle {
  owner: string;
  repo: string;
  slug: string;
  metadata: SkillMetadata;
  files: Array<{ path: string; contents: string }>;
  /** SHA-256 of the snapshot, `sha256(JSON.stringify({ files }))`. Verified against the server value when it has one. */
  sha256: string;
  /** The signed manifest entry this snapshot was verified against: signature, commit and sha256 all match. */
  manifest: SignedManifestEntry;
}

export function isAudited(metadata: SkillMetadata): boolean {
  return metadata.audit_status === 'passed' || metadata.audit_status === 'approved';
}

/** The `manifest` and `commit_sha` fields of the download envelope. Shape was already checked by parseSnapshotEnvelope. */
function readEnvelopeFields(buffer: Buffer): { manifest: unknown; commit: string | null } {
  const payload = JSON.parse(buffer.toString('utf-8')) as { manifest?: unknown; commit_sha?: unknown };
  return { manifest: payload.manifest, commit: typeof payload.commit_sha === 'string' ? payload.commit_sha : null };
}

/**
 * The signed manifest entry for a skill: the one in the download envelope, or
 * the one in GET /api/releases when the envelope has none. Null when neither
 * has a signed entry for this skill and commit.
 */
async function findManifestEntry(
  owner: string,
  repo: string,
  slug: string,
  fromEnvelope: unknown,
  commit: string | null,
): Promise<SignedManifestEntry | null> {
  const inEnvelope = parseManifestEntry(fromEnvelope);
  if (inEnvelope) return inEnvelope;
  let list: unknown;
  try {
    list = await getAPIClient().getReleases();
  } catch {
    return null;
  }
  if (!Array.isArray(list)) return null;
  for (const raw of list) {
    const entry = parseManifestEntry(raw);
    if (entry && entry.owner === owner && entry.repo === repo && entry.slug === slug && (!commit || entry.commit === commit.toLowerCase())) {
      return entry;
    }
  }
  return null;
}

/**
 * Fetch metadata and the snapshot for one skill. The download is verified
 * against the server-published SHA-256 inside `downloadSkill` (mismatch throws
 * ERR_INTEGRITY) and every path is validated, all before any caller writes.
 *
 * Then the signed manifest decides: the entry must carry a signature that
 * verifies against a key built into this CLI, it must be for this skill, and its
 * commit and SHA-256 must be the ones we received. A skill that is not in the
 * signed manifest, or whose signature or bytes do not match, is refused
 * ("not in the signed manifest", "signature does not verify", or an integrity
 * error). Nothing is written by this function.
 */
export async function fetchSnapshot(
  owner: string,
  repo: string,
  slug: string,
  beforeDownload?: (metadata: SkillMetadata) => void,
): Promise<SnapshotBundle> {
  const api = getAPIClient();
  const metadata = await api.getSkill(owner, repo, slug);
  beforeDownload?.(metadata);
  const buffer = await api.downloadSkill(owner, repo, slug);
  const files = parseSnapshotEnvelope(buffer);
  const sha256 = sha256Hex(JSON.stringify({ files }));
  const envelope = readEnvelopeFields(buffer);
  const entry = await findManifestEntry(owner, repo, slug, envelope.manifest, envelope.commit ?? metadata.commit_sha ?? null);
  const manifest = verifyDownloadAgainstManifest(entry, {
    owner,
    repo,
    slug,
    sha256,
    commits: [envelope.commit, metadata.commit_sha],
  });
  return { owner, repo, slug, metadata, files, sha256, manifest };
}
