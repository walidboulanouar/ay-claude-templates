import { createHash } from 'crypto';
import { CLIError } from '../utils/errors.js';

/**
 * Shape of the JSON payload served by GET /api/skills/:owner/:repo/:slug/download.
 * `sha256` (S09) is the byte-level SHA-256 of the exact snapshot object stored
 * in R2 — i.e. `JSON.stringify({ files })` as uploaded at publish time.
 * It is null/absent for snapshots published before the integrity rollout.
 */
export interface SnapshotDownloadPayload {
  files?: Array<{ path: string; contents: string }>;
  hash?: string;
  commit_sha?: string;
  sha256?: string | null;
}

/** SHA-256 lowercase hex digest. */
export function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

export type IntegrityResult = 'verified' | 'skipped';

/**
 * Verify a downloaded snapshot payload against the server-published SHA-256.
 *
 * The server stores the SHA over the exact serialized snapshot object
 * (`JSON.stringify({ files: [...] })`) uploaded to R2. Because that object was
 * produced by JSON.stringify, re-serializing the parsed `files` array in the
 * same envelope reproduces the identical bytes — so we can verify without
 * access to the raw R2 object.
 *
 * - Returns 'verified' when the SHA matches.
 * - Returns 'skipped' when the server published no SHA (old snapshot) — the
 *   caller should print a notice but MUST NOT hard-fail.
 * - Throws CLIError (ERR_INTEGRITY, exit 1) on mismatch. Callers must abort
 *   the install and leave no files behind.
 */
export function verifySnapshotSha256(payload: SnapshotDownloadPayload): IntegrityResult {
  if (!payload.sha256) return 'skipped';

  if (!Array.isArray(payload.files)) {
    throw new CLIError(
      'Snapshot download is malformed: expected a files array.',
      'ERR_INTEGRITY',
      1,
      'The server published an integrity SHA but sent no files. Try again or report this issue.',
    );
  }

  const expected = payload.sha256.toLowerCase();
  const canonical = JSON.stringify({ files: payload.files });
  const actual = sha256Hex(canonical);

  if (actual !== expected) {
    throw new CLIError(
      'Snapshot SHA mismatch — the downloaded skill failed integrity verification.',
      'ERR_INTEGRITY',
      1,
      `Expected sha256: ${expected}\n` +
      `Computed sha256: ${actual}\n` +
      'The snapshot may be corrupted or tampered with. Nothing was installed.\n' +
      'Try again; if it persists, report the skill at https://www.ayclaude.com.',
    );
  }

  return 'verified';
}
