import { existsSync } from 'fs';
import { mkdir, readFile, rename, writeFile } from 'fs/promises';
import { dirname, join } from 'path';
import { CLIError } from '../utils/errors.js';
import type { Roots } from './agents.js';
import type { SignedManifestEntry } from './manifest.js';

export const LOCK_FILE_NAME = 'ayc-lock.json';
export const LOCK_VERSION = 1;

export interface LockEntry {
  owner: string;
  repo: string;
  slug: string;
  /** Audited commit the snapshot was taken at. */
  commit: string;
  /** SHA-256 of the snapshot, same formula the platform uses at publish time. */
  sha256: string;
  /** Ed25519 signature (base64) of the signed manifest entry this install was verified against. Null for entries written before signing. */
  signature: string | null;
  /** Id of the key that made `signature`. */
  keyId?: string;
  /** `approved_at` and `license` of the signed entry: with owner, repo, slug, commit and sha256 they rebuild what the signature covers. */
  approvedAt?: string;
  license?: string | null;
  /** Agent ids the skill was installed for. */
  targets: string[];
  /**
   * Tree hash of the files written to disk (the value install verifies).
   * `ayc audit` compares the folder against it. Absent in older lockfiles.
   */
  tree?: string;
}

export interface LockFile {
  version: number;
  skills: Record<string, LockEntry>;
}

/** Project lockfile is `<project>/ayc-lock.json`, global is `~/.ayc/lock.json`. */
export function lockPath(scope: 'local' | 'global', roots: Roots): string {
  return scope === 'local' ? join(roots.projectRoot, LOCK_FILE_NAME) : join(roots.home, '.ayc', 'lock.json');
}

export function lockKey(owner: string, repo: string, slug: string): string {
  return `${owner}/${repo}@${slug}`;
}

export function emptyLock(): LockFile {
  return { version: LOCK_VERSION, skills: {} };
}

function isEntry(value: unknown): value is LockEntry {
  if (!value || typeof value !== 'object') return false;
  const e = value as Record<string, unknown>;
  return (
    typeof e.owner === 'string' &&
    typeof e.repo === 'string' &&
    typeof e.slug === 'string' &&
    typeof e.commit === 'string' &&
    typeof e.sha256 === 'string' &&
    (e.signature === null || typeof e.signature === 'string') &&
    Array.isArray(e.targets) &&
    e.targets.every((t) => typeof t === 'string') &&
    (e.tree === undefined || typeof e.tree === 'string') &&
    (e.keyId === undefined || typeof e.keyId === 'string') &&
    (e.approvedAt === undefined || typeof e.approvedAt === 'string') &&
    (e.license === undefined || e.license === null || typeof e.license === 'string')
  );
}

/** Read a lockfile. Returns null when it does not exist; throws ERR_LOCK when it is invalid. */
export async function readLock(path: string): Promise<LockFile | null> {
  if (!existsSync(path)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(path, 'utf-8'));
  } catch {
    throw new CLIError(`Lockfile is not valid JSON: ${path}`, 'ERR_LOCK');
  }
  const lock = parsed as Partial<LockFile> | null;
  if (!lock || typeof lock !== 'object' || typeof lock.version !== 'number' || !lock.skills || typeof lock.skills !== 'object') {
    throw new CLIError(`Lockfile is malformed: ${path}`, 'ERR_LOCK', 1, 'Expected { "version": 1, "skills": { ... } }');
  }
  if (lock.version > LOCK_VERSION) {
    throw new CLIError(
      `Lockfile version ${lock.version} is newer than this CLI understands (${LOCK_VERSION}).`,
      'ERR_LOCK',
      1,
      'Update the CLI: npm install -g @ay-claude/cli',
    );
  }
  for (const [key, entry] of Object.entries(lock.skills)) {
    if (!isEntry(entry)) {
      throw new CLIError(`Lockfile entry "${key}" is malformed: ${path}`, 'ERR_LOCK');
    }
  }
  return { version: lock.version, skills: lock.skills as Record<string, LockEntry> };
}

/** Write with sorted keys and a trailing newline so diffs stay small. Atomic via rename. */
export async function writeLock(path: string, lock: LockFile): Promise<void> {
  const skills: Record<string, LockEntry> = {};
  for (const key of Object.keys(lock.skills).sort()) {
    const e = lock.skills[key];
    skills[key] = {
      owner: e.owner,
      repo: e.repo,
      slug: e.slug,
      commit: e.commit,
      sha256: e.sha256,
      signature: e.signature,
      ...(e.keyId ? { keyId: e.keyId } : {}),
      ...(e.approvedAt ? { approvedAt: e.approvedAt } : {}),
      ...(e.license !== undefined ? { license: e.license } : {}),
      targets: e.targets,
      ...(e.tree ? { tree: e.tree } : {}),
    };
  }
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  await writeFile(tmp, JSON.stringify({ version: lock.version, skills }, null, 2) + '\n', 'utf-8');
  await rename(tmp, path);
}

/** The signed manifest entry a lock entry was written from, or null when it has none. */
export function lockEntryManifest(entry: LockEntry): SignedManifestEntry | null {
  if (!entry.signature || !entry.keyId || !entry.approvedAt) return null;
  return {
    owner: entry.owner,
    repo: entry.repo,
    slug: entry.slug,
    commit: entry.commit,
    sha256: entry.sha256,
    license: entry.license ?? null,
    approved_at: entry.approvedAt,
    key_id: entry.keyId,
    signature: entry.signature,
  };
}

/** Add or replace one entry. A signature is kept only when the commit did not change. */
export async function upsertLockEntry(path: string, entry: LockEntry): Promise<void> {
  const lock = (await readLock(path)) ?? emptyLock();
  const key = lockKey(entry.owner, entry.repo, entry.slug);
  const previous = lock.skills[key];
  lock.skills[key] = {
    ...entry,
    signature: entry.signature ?? (previous && previous.commit === entry.commit ? previous.signature : null),
    ...(entry.signature === null && previous && previous.commit === entry.commit && previous.keyId
      ? { keyId: previous.keyId, approvedAt: previous.approvedAt, license: previous.license }
      : {}),
  };
  await writeLock(path, lock);
}

/** Remove every entry whose slug matches `name`. Returns how many were removed. */
export async function removeLockEntries(path: string, name: string): Promise<number> {
  const lock = await readLock(path).catch(() => null);
  if (!lock) return 0;
  let removed = 0;
  for (const [key, entry] of Object.entries(lock.skills)) {
    if (entry.slug === name || entry.slug.replace(/[^a-zA-Z0-9_-]/g, '-') === name) {
      delete lock.skills[key];
      removed += 1;
    }
  }
  if (removed > 0) await writeLock(path, lock);
  return removed;
}
