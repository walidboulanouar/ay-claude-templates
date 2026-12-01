import { createPublicKey, verify } from 'crypto';
import { CLIError } from '../utils/errors.js';
import { getTrustedKeys, type TrustedKey } from './manifest-keys.js';

/**
 * Signed release manifest: what the server says is installable, and the check
 * that the CLI runs before it writes a skill.
 *
 * The signed bytes are the canonical JSON of
 *   { approved_at, commit, license, owner, repo, sha256, slug }
 * (keys sorted, no whitespace). The server builds the same string in
 * services/market-api/src/lib/manifest-signing.ts; db/README.md documents it.
 * Change both together or nothing verifies.
 */

/** JSON with object keys sorted at every level, no whitespace. Arrays keep their order. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    const text = JSON.stringify(value);
    if (text === undefined) throw new Error('canonicalJson: value cannot be represented in JSON');
    return text;
  }
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item === undefined ? null : item)).join(',')}]`;
  const record = value as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of Object.keys(record).sort()) {
    if (record[key] === undefined) continue;
    parts.push(`${JSON.stringify(key)}:${canonicalJson(record[key])}`);
  }
  return `{${parts.join(',')}}`;
}

/** A manifest entry as the server signs it, plus the signature. */
export interface SignedManifestEntry {
  owner: string;
  repo: string;
  slug: string;
  /** Full 40 character commit. */
  commit: string;
  /** SHA-256 of the snapshot, `sha256(JSON.stringify({ files }))`. */
  sha256: string;
  license: string | null;
  approved_at: string;
  key_id: string;
  /** Base64 Ed25519 signature. */
  signature: string;
}

const COMMIT_RE = /^[0-9a-f]{40}$/;
const SHA_RE = /^[0-9a-f]{64}$/;

export function manifestPayloadJson(entry: SignedManifestEntry): string {
  return canonicalJson({
    owner: entry.owner,
    repo: entry.repo,
    slug: entry.slug,
    commit: entry.commit,
    sha256: entry.sha256,
    license: entry.license ?? null,
    approved_at: entry.approved_at,
  });
}

function notInManifest(label: string, why: string): CLIError {
  return new CLIError(
    `${label} is not in the signed manifest (${why}).`,
    'ERR_MANIFEST',
    1,
    'Nothing was installed. Only skills that AY Claude has approved and signed can be installed.',
  );
}

function badSignature(label: string, why: string): CLIError {
  return new CLIError(
    `The signature does not verify for ${label} (${why}).`,
    'ERR_SIGNATURE',
    1,
    'Nothing was installed. The skill list or its files may have been tampered with. ' +
      'Update the CLI (npm install -g @ay-claude/cli) and try again; if it persists, report it at https://www.ayclaude.com.',
  );
}

/** Read a manifest entry from the download envelope (`manifest`) or a /api/releases row. Null when it is not a signed entry. */
export function parseManifestEntry(raw: unknown): SignedManifestEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const commit = typeof r.commit === 'string' ? r.commit : typeof r.commit_sha === 'string' ? r.commit_sha : null;
  const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
  const owner = str(r.owner);
  const repo = str(r.repo);
  const slug = str(r.slug);
  const sha256 = str(r.sha256);
  const approvedAt = str(r.approved_at);
  const keyId = str(r.key_id);
  const signature = str(r.signature);
  if (!owner || !repo || !slug || !commit || !sha256 || !approvedAt || !keyId || !signature) return null;
  if (r.license !== undefined && r.license !== null && typeof r.license !== 'string') return null;
  return {
    owner,
    repo,
    slug,
    commit,
    sha256,
    license: typeof r.license === 'string' ? r.license : null,
    approved_at: approvedAt,
    key_id: keyId,
    signature,
  };
}

function findKey(keys: TrustedKey[], keyId: string): TrustedKey | null {
  return keys.find((k) => k.id === keyId) ?? null;
}

/** Check one Ed25519 signature over `data` with the trusted key `keyId`. Never throws. */
export function signatureVerifies(data: string, signatureBase64: string, keyId: string, keys: TrustedKey[] = getTrustedKeys()): boolean {
  const key = findKey(keys, keyId);
  if (!key) return false;
  try {
    return verify(null, Buffer.from(data, 'utf-8'), createPublicKey(key.publicKey), Buffer.from(signatureBase64, 'base64'));
  } catch {
    return false;
  }
}

/** Throws unless the entry is well formed and its signature verifies against a trusted key. */
export function verifyManifestSignature(entry: SignedManifestEntry, keys: TrustedKey[] = getTrustedKeys()): void {
  const label = `${entry.owner}/${entry.repo}@${entry.slug}`;
  if (keys.length === 0) {
    throw new CLIError(
      'This build of the CLI has no trusted manifest keys, so it cannot verify any skill.',
      'ERR_SIGNATURE',
      1,
      'Update the CLI: npm install -g @ay-claude/cli',
    );
  }
  if (!COMMIT_RE.test(entry.commit) || !SHA_RE.test(entry.sha256)) throw badSignature(label, 'the entry is malformed');
  if (!findKey(keys, entry.key_id)) throw badSignature(label, `key ${entry.key_id} is not trusted by this CLI`);
  if (!signatureVerifies(manifestPayloadJson(entry), entry.signature, entry.key_id, keys)) {
    throw badSignature(label, 'the entry was changed or signed by another key');
  }
}

export interface DownloadFacts {
  owner: string;
  repo: string;
  slug: string;
  /** SHA-256 the CLI computed over the files it received. */
  sha256: string;
  /** Commits the server reported for the download and the metadata. Each one that is present must match. */
  commits: Array<string | null | undefined>;
}

/**
 * Verify the signature, then check that the entry is for this skill and that the
 * downloaded bytes and commit are the signed ones. Throws a CLIError otherwise.
 */
export function verifyDownloadAgainstManifest(
  entry: SignedManifestEntry | null,
  facts: DownloadFacts,
  keys: TrustedKey[] = getTrustedKeys(),
): SignedManifestEntry {
  const label = `${facts.owner}/${facts.repo}@${facts.slug}`;
  if (!entry) throw notInManifest(label, 'the server sent no signed entry');
  verifyManifestSignature(entry, keys);
  if (entry.owner !== facts.owner || entry.repo !== facts.repo || entry.slug !== facts.slug) {
    throw notInManifest(label, `the signed entry is for ${entry.owner}/${entry.repo}@${entry.slug}`);
  }
  for (const commit of facts.commits) {
    if (commit && commit.toLowerCase() !== entry.commit) {
      throw notInManifest(label, `the server offered commit ${commit.slice(0, 7)}, the signed commit is ${entry.commit.slice(0, 7)}`);
    }
  }
  if (facts.sha256 !== entry.sha256) {
    throw new CLIError(
      `The downloaded files for ${label} do not match the signed manifest.`,
      'ERR_INTEGRITY',
      1,
      `Signed sha256: ${entry.sha256}\nDownloaded:    ${facts.sha256}\nNothing was installed. The files may have been tampered with.`,
    );
  }
  return entry;
}

// ---------------------------------------------------------------------------
// Revocation list
// ---------------------------------------------------------------------------

export type RevocationSignatureStatus = 'verified' | 'unsigned' | 'invalid';

/**
 * Check the signature of GET /api/revocations. It covers the canonical JSON of
 * the `revocations` array exactly as the server sent it (`rawRevocations`).
 * 'unsigned' when the server sent no signature.
 */
export function checkRevocationSignature(
  rawRevocations: unknown[],
  signature: string | null,
  keyId: string | null,
  keys: TrustedKey[] = getTrustedKeys(),
): RevocationSignatureStatus {
  if (!signature) return 'unsigned';
  if (!keyId) return 'invalid';
  return signatureVerifies(canonicalJson(rawRevocations), signature, keyId, keys) ? 'verified' : 'invalid';
}
