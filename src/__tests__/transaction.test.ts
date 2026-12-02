import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

// Controls for the fs/promises rename mock. Everything passes through to the
// real implementation unless a flag is set.
const control = vi.hoisted(() => ({
  /** All renames throw EXDEV (simulates tmp on a different mount). */
  exdev: false,
  /** Renames whose src contains this substring fail with EACCES. */
  failSrcIncludes: null as string | null,
  renameCalls: 0,
}));

vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs/promises')>();
  return {
    ...actual,
    rename: vi.fn(async (src: string, dest: string) => {
      control.renameCalls += 1;
      if (control.exdev) {
        const err = new Error('EXDEV: cross-device link not permitted') as NodeJS.ErrnoException;
        err.code = 'EXDEV';
        throw err;
      }
      if (control.failSrcIncludes && String(src).includes(control.failSrcIncludes)) {
        const err = new Error('EACCES: permission denied') as NodeJS.ErrnoException;
        err.code = 'EACCES';
        throw err;
      }
      return actual.rename(src, dest);
    }),
  };
});

import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'fs/promises';
import {
  beginTransaction,
  cleanStaleTmpDirs,
  listBackups,
  pruneBackups,
  removeInstallArtifacts,
  restoreLatestBackup,
} from '../core/transaction.js';
import { CLIError } from '../utils/errors.js';

const NAME = 'my-skill';
let skillsDir: string;

async function writeVersion(dir: string, marker: string) {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'SKILL.md'), marker, 'utf-8');
}

async function liveMarker(): Promise<string> {
  return readFile(join(skillsDir, NAME, 'SKILL.md'), 'utf-8');
}

async function entries(): Promise<string[]> {
  return (await readdir(skillsDir)).sort();
}

beforeEach(async () => {
  control.exdev = false;
  control.failSrcIncludes = null;
  control.renameCalls = 0;
  skillsDir = await mkdtemp(join(tmpdir(), 'ayc-tx-'));
});

afterEach(async () => {
  await rm(skillsDir, { recursive: true, force: true });
});

describe('transaction (C02)', () => {
  it('commits a fresh install: staged dir becomes live, no tmp left', async () => {
    const tx = await beginTransaction(skillsDir, NAME);
    expect(tx.stageDir).toContain(`${NAME}.tmp-`);

    await writeFile(join(tx.stageDir, 'SKILL.md'), 'v1', 'utf-8');
    const { backupDir } = await tx.commit();

    expect(backupDir).toBeNull();
    expect(await liveMarker()).toBe('v1');
    expect(await entries()).toEqual([NAME]);
  });

  it('backs up the previous version on reinstall and keeps exactly one backup', async () => {
    for (const version of ['v1', 'v2', 'v3']) {
      const tx = await beginTransaction(skillsDir, NAME);
      await writeFile(join(tx.stageDir, 'SKILL.md'), version, 'utf-8');
      await tx.commit();
    }

    expect(await liveMarker()).toBe('v3');
    const backups = await listBackups(skillsDir, NAME);
    expect(backups).toHaveLength(1);
    // The single kept backup is the immediately-previous version.
    expect(await readFile(join(backups[0].path, 'SKILL.md'), 'utf-8')).toBe('v2');
  });

  it('abort removes the staged dir and leaves the live version untouched', async () => {
    await writeVersion(join(skillsDir, NAME), 'v1');

    const tx = await beginTransaction(skillsDir, NAME);
    await writeFile(join(tx.stageDir, 'SKILL.md'), 'half-written', 'utf-8');
    await tx.abort();

    expect(await liveMarker()).toBe('v1');
    expect(await entries()).toEqual([NAME]);
  });

  it('restores the previous version when the final swap fails mid-commit', async () => {
    await writeVersion(join(skillsDir, NAME), 'v1');

    const tx = await beginTransaction(skillsDir, NAME);
    await writeFile(join(tx.stageDir, 'SKILL.md'), 'v2', 'utf-8');

    // Fail only the stage→live rename (src is the .tmp- dir); the backup
    // rename and the restore rename go through.
    control.failSrcIncludes = '.tmp-';
    await expect(tx.commit()).rejects.toThrow('EACCES');
    control.failSrcIncludes = null;
    await tx.abort();

    // Old version is back in place; no backup or tmp debris remains.
    expect(await liveMarker()).toBe('v1');
    expect(await entries()).toEqual([NAME]);
  });

  it('falls back to copy + cleanup when rename crosses devices (EXDEV)', async () => {
    await writeVersion(join(skillsDir, NAME), 'v1');

    const tx = await beginTransaction(skillsDir, NAME);
    await writeFile(join(tx.stageDir, 'SKILL.md'), 'v2', 'utf-8');

    control.exdev = true;
    const { backupDir } = await tx.commit();
    control.exdev = false;

    expect(control.renameCalls).toBeGreaterThan(0);
    expect(await liveMarker()).toBe('v2');
    expect(backupDir).not.toBeNull();
    expect(await readFile(join(backupDir!, 'SKILL.md'), 'utf-8')).toBe('v1');
    // Stage dir fully cleaned up despite the copy fallback.
    expect((await entries()).filter((e) => e.includes('.tmp-'))).toEqual([]);
  });

  it('beginTransaction cleans stale tmp dirs for this skill only', async () => {
    await mkdir(join(skillsDir, `${NAME}.tmp-deadbeef`), { recursive: true });
    await writeFile(join(skillsDir, `${NAME}.tmp-deadbeef`, 'junk'), 'x', 'utf-8');
    await mkdir(join(skillsDir, 'other-skill.tmp-cafe'), { recursive: true });

    const tx = await beginTransaction(skillsDir, NAME);

    expect(existsSync(join(skillsDir, `${NAME}.tmp-deadbeef`))).toBe(false);
    expect(existsSync(join(skillsDir, 'other-skill.tmp-cafe'))).toBe(true);
    await tx.abort();
  });

  it('cleanStaleTmpDirs is a no-op when the skills dir does not exist', async () => {
    const removed = await cleanStaleTmpDirs(join(skillsDir, 'nope'), NAME);
    expect(removed).toEqual([]);
  });

  it('listBackups sorts newest first and ignores non-numeric suffixes', async () => {
    await writeVersion(join(skillsDir, `${NAME}.bak-100`), 'old');
    await writeVersion(join(skillsDir, `${NAME}.bak-200`), 'newer');
    await writeVersion(join(skillsDir, `${NAME}.bak-garbage`), 'junk');

    const backups = await listBackups(skillsDir, NAME);
    expect(backups.map((b) => b.timestamp)).toEqual([200, 100]);
  });

  it('pruneBackups keeps only the most recent N', async () => {
    await writeVersion(join(skillsDir, `${NAME}.bak-100`), 'a');
    await writeVersion(join(skillsDir, `${NAME}.bak-200`), 'b');
    await writeVersion(join(skillsDir, `${NAME}.bak-300`), 'c');

    await pruneBackups(skillsDir, NAME, 1);

    const backups = await listBackups(skillsDir, NAME);
    expect(backups.map((b) => b.timestamp)).toEqual([300]);
  });

  it('restoreLatestBackup swaps live and backup (reversible rollback)', async () => {
    await writeVersion(join(skillsDir, NAME), 'v2');
    await writeVersion(join(skillsDir, `${NAME}.bak-100`), 'v1');

    const result = await restoreLatestBackup(skillsDir, NAME);
    expect(await liveMarker()).toBe('v1');
    expect(result.newBackupDir).not.toBeNull();

    // The displaced current version is the (only) new backup.
    const backups = await listBackups(skillsDir, NAME);
    expect(backups).toHaveLength(1);
    expect(await readFile(join(backups[0].path, 'SKILL.md'), 'utf-8')).toBe('v2');

    // Rolling back again returns to v2.
    await restoreLatestBackup(skillsDir, NAME);
    expect(await liveMarker()).toBe('v2');
  });

  it('restoreLatestBackup throws ERR_NOT_FOUND when no backup exists', async () => {
    await writeVersion(join(skillsDir, NAME), 'v1');
    await expect(restoreLatestBackup(skillsDir, NAME)).rejects.toThrowError(CLIError);
    await expect(restoreLatestBackup(skillsDir, NAME)).rejects.toMatchObject({ code: 'ERR_NOT_FOUND' });
  });

  it('removeInstallArtifacts wipes backups and stale tmp dirs', async () => {
    await writeVersion(join(skillsDir, `${NAME}.bak-100`), 'a');
    await writeVersion(join(skillsDir, `${NAME}.tmp-abc`), 'b');

    await removeInstallArtifacts(skillsDir, NAME);

    expect(await entries()).toEqual([]);
  });
});
