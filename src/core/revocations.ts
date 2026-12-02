import { getAPIClient } from './api-client.js';
import { getTrustedKeys } from './manifest-keys.js';
import { checkRevocationSignature, type RevocationSignatureStatus } from './manifest.js';
import { fetchRemoteList, type RemoteResult } from './remote-cache.js';

/**
 * Revoked skills. The API publishes `GET /api/revocations`:
 * `{ revocations: [{ owner, repo, slug, commits: string[] | "all", reason, revoked_at }], signature, key_id }`.
 *
 * The client fetches the whole list. It sends no skill names, paths or file
 * contents. `signature` is an Ed25519 signature over the canonical JSON of the
 * `revocations` array; `verifyRevocationList` checks it against the built-in keys.
 */
export interface Revocation {
  owner: string;
  repo: string;
  slug: string;
  commits: string[] | 'all';
  reason: string;
  revoked_at: string;
}

export interface RevocationList {
  revocations: Revocation[];
  signature: string | null;
  /** Id of the key that made `signature`. */
  keyId: string | null;
  /** The `revocations` array exactly as the server sent it. This is what the signature covers. */
  raw: unknown[];
  /** Entries in the response that were malformed and ignored. */
  dropped: number;
}

export function parseRevocations(raw: unknown): RevocationList {
  const body = raw as { revocations?: unknown; signature?: unknown; key_id?: unknown } | null;
  if (!body || typeof body !== 'object' || !Array.isArray(body.revocations)) {
    throw new Error('Expected { "revocations": [...] }');
  }
  const revocations: Revocation[] = [];
  let dropped = 0;
  for (const item of body.revocations) {
    const r = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const commits =
      r.commits === 'all'
        ? ('all' as const)
        : Array.isArray(r.commits) && r.commits.every((c) => typeof c === 'string')
          ? (r.commits as string[])
          : null;
    if (typeof r.owner !== 'string' || !r.owner || typeof r.repo !== 'string' || !r.repo || typeof r.slug !== 'string' || !r.slug || !commits) {
      dropped += 1;
      continue;
    }
    revocations.push({
      owner: r.owner,
      repo: r.repo,
      slug: r.slug,
      commits,
      reason: typeof r.reason === 'string' ? r.reason : '',
      revoked_at: typeof r.revoked_at === 'string' ? r.revoked_at : '',
    });
  }
  return {
    revocations,
    signature: typeof body.signature === 'string' ? body.signature : null,
    keyId: typeof body.key_id === 'string' ? body.key_id : null,
    raw: body.revocations,
    dropped,
  };
}

/** 'verified', 'unsigned' (the server sent no signature) or 'invalid' (it did not verify). */
export function verifyRevocationList(list: RevocationList): RevocationSignatureStatus {
  return checkRevocationSignature(list.raw, list.signature, list.keyId);
}

/**
 * Whether a revocation list with this signature status must fail `ayc audit`.
 * A list that does not verify always fails. A list with no signature fails too once
 * the CLI has keys to check it with, because stripping the signature would
 * otherwise turn a failure into a warning. A build with no keys at all (a
 * development build) cannot verify anything, so there it stays a warning.
 */
export function revocationListFails(status: RevocationSignatureStatus | 'none'): boolean {
  if (status === 'invalid') return true;
  return status === 'unsigned' && getTrustedKeys().length > 0;
}

function sameCommit(a: string, b: string): boolean {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  if (x === y) return true;
  // A short SHA (7 or more characters) matches the full one it starts.
  return Math.min(x.length, y.length) >= 7 && (x.startsWith(y) || y.startsWith(x));
}

export interface SkillIdentity {
  owner: string;
  repo: string;
  slug: string;
  /** Commit the installed copy was taken at, when known. */
  commit: string | null;
}

/** First revocation that covers this skill and commit, or null. */
export function matchRevocation(list: RevocationList, skill: SkillIdentity): Revocation | null {
  for (const r of list.revocations) {
    if (r.owner.toLowerCase() !== skill.owner.toLowerCase()) continue;
    if (r.repo.toLowerCase() !== skill.repo.toLowerCase()) continue;
    if (r.slug.toLowerCase() !== skill.slug.toLowerCase()) continue;
    if (r.commits === 'all') return r;
    // An unknown commit cannot be cleared, so a commit-specific revocation applies.
    if (!skill.commit || r.commits.some((c) => sameCommit(c, skill.commit!))) return r;
  }
  return null;
}

export function fetchRevocations(options: { home: string; offline?: boolean; now?: number }): Promise<RemoteResult<RevocationList>> {
  return fetchRemoteList<RevocationList>({
    name: 'revocations',
    home: options.home,
    label: 'revocation list',
    offline: options.offline,
    now: options.now,
    fetch: () => getAPIClient().getRevocations(),
    parse: parseRevocations,
  });
}
