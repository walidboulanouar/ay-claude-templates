import { randomBytes } from 'crypto';
import { existsSync } from 'fs';
import { cp, mkdir, readdir, rename, rm } from 'fs/promises';
import { join } from 'path';
import { CLIError } from '../utils/errors.js';

/**
 * Stage → commit install transaction (C02).
 *
 * Layout inside a skills dir for a skill named `<name>`:
 *   <skillsDir>/<name>              — live install
 *   <skillsDir>/<name>.tmp-<rand>   — staging dir while an install is running
 *   <skillsDir>/<name>.bak-<ts>     — most-recent previous version (max 1 kept)
 *
 * Guarantees:
 * - The live dir is only ever swapped in with rename() (atomic on the same
 *   filesystem). A crash mid-install never leaves a half-written live dir.
 * - If a previous version exists it is moved to a `.bak-<ts>` dir BEFORE the
 *   new dir goes live; older backups are deleted only AFTER the new dir is in
 *   place. Exactly one (the most recent) backup is kept.
 * - Cross-device renames (EXDEV) fall back to recursive copy + cleanup.
 * - Stale `.tmp-*` dirs from a killed process are cleaned the next time that
 *   skill is installed.
 */

const TMP_INFIX = '.tmp-';
const BAK_INFIX = '.bak-';

export interface BackupInfo {
  /** Directory entry name, e.g. `my-skill.bak-1719900000000` */
  dirName: string;
  /** Absolute path to the backup directory */
  path: string;
  /** Millisecond timestamp encoded in the dir name */
  timestamp: number;
}

export interface CommitResult {
  /** Absolute path of the backup created for the replaced version, if any. */
  backupDir: string | null;
}

export interface InstallTransaction {
  /** Absolute path of the staging dir — write all incoming files here. */
  stageDir: string;
  /** Atomically swap the staged dir into place (backing up any previous version). */
  commit(): Promise<CommitResult>;
  /** Discard the staged dir. No-op after a successful commit. */
  abort(): Promise<void>;
}

/**
 * Move a directory, falling back to recursive copy + delete when the rename
 * crosses filesystems (EXDEV — e.g. tmp on a different mount).
 */
export async function movePath(src: string, dest: string): Promise<void> {
  try {
    await rename(src, dest);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code !== 'EXDEV') throw error;
    await cp(src, dest, { recursive: true });
    await rm(src, { recursive: true, force: true });
  }
}

/**
 * Remove stale `.tmp-*` staging dirs for a skill (leftovers from a killed
 * process). Returns the entry names that were removed.
 */
export async function cleanStaleTmpDirs(skillsDir: string, name: string): Promise<string[]> {
  const prefix = `${name}${TMP_INFIX}`;
  const removed: string[] = [];
  let entries: string[];
  try {
    entries = await readdir(skillsDir);
  } catch {
    return removed; // skills dir doesn't exist yet — nothing stale
  }
  for (const entry of entries) {
    if (!entry.startsWith(prefix)) continue;
    await rm(join(skillsDir, entry), { recursive: true, force: true });
    removed.push(entry);
  }
  return removed;
}

/**
 * List available backups for a skill, newest first.
 */
export async function listBackups(skillsDir: string, name: string): Promise<BackupInfo[]> {
  const prefix = `${name}${BAK_INFIX}`;
  let entries: string[];
  try {
    entries = await readdir(skillsDir);
  } catch {
    return [];
  }
  const backups: BackupInfo[] = [];
  for (const entry of entries) {
    if (!entry.startsWith(prefix)) continue;
    const timestamp = Number(entry.slice(prefix.length));
    if (!Number.isFinite(timestamp)) continue;
    backups.push({ dirName: entry, path: join(skillsDir, entry), timestamp });
  }
  backups.sort((a, b) => b.timestamp - a.timestamp);
  return backups;
}

/**
 * Delete all but the `keep` most-recent backups for a skill.
 */
export async function pruneBackups(skillsDir: string, name: string, keep = 1): Promise<void> {
  const backups = await listBackups(skillsDir, name);
  for (const backup of backups.slice(keep)) {
    await rm(backup.path, { recursive: true, force: true });
  }
}

/**
 * Remove every install artifact for a skill: backups and stale staging dirs.
 * Used by uninstall so nothing is left behind.
 */
export async function removeInstallArtifacts(skillsDir: string, name: string): Promise<void> {
  await cleanStaleTmpDirs(skillsDir, name);
  await pruneBackups(skillsDir, name, 0);
}

/** Next non-colliding `<name>.bak-<ts>` path (monotonic even within one ms). */
export function nextBackupPath(skillsDir: string, name: string): string {
  let ts = Date.now();
  let candidate = join(skillsDir, `${name}${BAK_INFIX}${ts}`);
  while (existsSync(candidate)) {
    ts += 1;
    candidate = join(skillsDir, `${name}${BAK_INFIX}${ts}`);
  }
  return candidate;
}

/**
 * Begin a staged install for `<skillsDir>/<name>`.
 *
 * Cleans any stale staging dirs for this skill, then creates a fresh
 * `<name>.tmp-<rand>` staging dir. Write all files into `stageDir`, then call
 * `commit()`. On any failure call `abort()` — the live dir (and any previous
 * version) is untouched until commit, and commit itself restores the backup
 * if the final swap fails.
 */
export async function beginTransaction(skillsDir: string, name: string): Promise<InstallTransaction> {
  // Hygiene: a killed process may have left `.tmp-*` dirs behind.
  await cleanStaleTmpDirs(skillsDir, name);

  const stageDir = join(skillsDir, `${name}${TMP_INFIX}${randomBytes(6).toString('hex')}`);
  await mkdir(stageDir, { recursive: true });

  const destDir = join(skillsDir, name);
  let committed = false;

  return {
    stageDir,

    async commit(): Promise<CommitResult> {
      let backupDir: string | null = null;

      // 1. Move any previous version out of the way BEFORE the new dir goes
      //    live — it becomes the rollback target.
      if (existsSync(destDir)) {
        backupDir = nextBackupPath(skillsDir, name);
        await movePath(destDir, backupDir);
      }

      // 2. Atomic swap: staged dir becomes the live dir.
      try {
        await movePath(stageDir, destDir);
      } catch (error) {
        // Restore the previous version if we displaced it this run.
        if (backupDir) {
          await movePath(backupDir, destDir).catch(() => {});
        }
        await rm(stageDir, { recursive: true, force: true }).catch(() => {});
        throw error;
      }

      committed = true;

      // 3. Only now that the new dir is in place, drop older backups —
      //    keep exactly the 1 most recent.
      await pruneBackups(skillsDir, name, 1);

      return { backupDir };
    },

    async abort(): Promise<void> {
      if (committed) return; // never delete a successfully installed dir
      await rm(stageDir, { recursive: true, force: true }).catch(() => {});
    },
  };
}

export interface RestoreResult {
  /** Backup dir that was promoted to live. */
  restoredFrom: string;
  /** Where the (previous) current version was parked, if one existed. */
  newBackupDir: string | null;
}

/**
 * Restore the most recent backup for a skill (`ay-claude rollback <skill>`).
 * The current live version (if any) becomes the new backup, so rolling back
 * twice returns to where you started.
 */
export async function restoreLatestBackup(skillsDir: string, name: string): Promise<RestoreResult> {
  const backups = await listBackups(skillsDir, name);
  if (backups.length === 0) {
    throw new CLIError(
      `No backup available for "${name}".`,
      'ERR_NOT_FOUND',
      1,
      'Backups are created when a skill is reinstalled or updated. List installs with: ay-claude list',
    );
  }

  const latest = backups[0];
  const destDir = join(skillsDir, name);
  let newBackupDir: string | null = null;

  if (existsSync(destDir)) {
    newBackupDir = nextBackupPath(skillsDir, name);
    await movePath(destDir, newBackupDir);
  }

  try {
    await movePath(latest.path, destDir);
  } catch (error) {
    // Put the current version back if we displaced it.
    if (newBackupDir) {
      await movePath(newBackupDir, destDir).catch(() => {});
    }
    throw error;
  }

  // Keep exactly 1 backup (the version we just replaced, when there was one).
  await pruneBackups(skillsDir, name, 1);

  return { restoredFrom: latest.path, newBackupDir };
}
