/**
 * E2E (C03): install → verify → upgrade → rollback → uninstall against a
 * LOCAL mock API server speaking the real envelope contract over real HTTP.
 * Real axios, real filesystem (temp dir), real registry — only auth/keytar
 * and the install location are stubbed. No network, no external services.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { existsSync } from 'fs';
import { mkdir, readdir, readFile, rm, writeFile } from 'fs/promises';
import { join } from 'path';

// Temp dirs must be computable at hoist time (globals only — imported
// bindings like path.join are not initialized yet inside vi.hoisted).
const { TMP_BASE, TMP_INSTALL } = vi.hoisted(() => {
  const base = `${process.env.TMPDIR || '/tmp'}/ayc-e2e-lifecycle-${process.pid}-${Date.now()}`;
  return { TMP_BASE: base, TMP_INSTALL: `${base}/install` };
});

// keytar is a native module — never load it in tests.
vi.mock('../../core/auth.js', () => ({
  SecureTokenStorage: {
    getToken: vi.fn().mockResolvedValue(null),
  },
}));

// Redirect the install root (the "temp HOME") — everything else is real.
vi.mock('../../utils/paths.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../utils/paths.js')>();
  return {
    ...actual,
    detectScope: vi.fn(() => 'local' as const),
    getClaudePaths: vi.fn(() => ({ global: TMP_BASE, local: TMP_INSTALL, config: TMP_BASE })),
    getInstallDir: vi.fn(() => TMP_INSTALL),
  };
});

import { installCommand } from '../../commands/install.js';
import { rollbackCommand } from '../../commands/rollback.js';
import { uninstallCommand } from '../../commands/uninstall.js';
import { getInstalledPackages } from '../../core/registry.js';
import { skillFixture, startMockApi, type MockApi, type SnapshotFile } from './mock-api.js';

const REF = 'octo/repo@my-skill';
const KEY = 'octo/repo/my-skill';
const SKILLS_DIR = join(TMP_INSTALL, 'skills');
const LIVE_DIR = join(SKILLS_DIR, 'my-skill');

const V1_FILES: SnapshotFile[] = [
  { path: 'SKILL.md', contents: '# My Skill v1' },
  { path: 'scripts/run.sh', contents: '#!/bin/sh\necho v1\n' },
  { path: 'legacy.md', contents: 'only present in v1' },
];

const V2_FILES: SnapshotFile[] = [
  { path: 'SKILL.md', contents: '# My Skill v2' },
  { path: 'scripts/run.sh', contents: '#!/bin/sh\necho v2\n' },
  { path: 'extra.md', contents: 'new in v2' },
];

let api: MockApi;
let consoleErrorSpy: ReturnType<typeof vi.spyOn>;
let consoleLogSpy: ReturnType<typeof vi.spyOn>;
const savedExitCode = process.exitCode;

async function skillsEntries(): Promise<string[]> {
  if (!existsSync(SKILLS_DIR)) return [];
  return (await readdir(SKILLS_DIR)).sort();
}

async function backupDirs(): Promise<string[]> {
  return (await skillsEntries()).filter((e) => e.startsWith('my-skill.bak-'));
}

async function tmpDirs(): Promise<string[]> {
  return (await skillsEntries()).filter((e) => e.includes('.tmp-'));
}

async function assertFilesOnDisk(dir: string, files: SnapshotFile[]) {
  for (const file of files) {
    expect(await readFile(join(dir, file.path), 'utf-8')).toBe(file.contents);
  }
}

beforeAll(async () => {
  api = await startMockApi();
  process.env.AY_CLAUDE_API_URL = api.url;
});

afterAll(async () => {
  delete process.env.AY_CLAUDE_API_URL;
  await api.close();
});

beforeEach(async () => {
  process.exitCode = 0;
  api.reset();
  await mkdir(TMP_BASE, { recursive: true });
  consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(async () => {
  process.exitCode = savedExitCode ?? 0;
  consoleErrorSpy.mockRestore();
  consoleLogSpy.mockRestore();
  await rm(TMP_BASE, { recursive: true, force: true });
});

describe('e2e lifecycle: install → verify → upgrade → rollback → uninstall', () => {
  it('fresh install over HTTP: files, manifest, registry — no tmp/bak debris', async () => {
    api.skills.set(KEY, skillFixture('1.0.0', V1_FILES));

    await installCommand([REF], { local: true });

    expect(process.exitCode).toBe(0);
    await assertFilesOnDisk(LIVE_DIR, V1_FILES);

    const manifest = JSON.parse(await readFile(join(LIVE_DIR, '.claude-install.json'), 'utf-8'));
    expect(manifest).toMatchObject({ source: 'remote', version: '1.0.0', name: 'my-skill' });

    const installed = await getInstalledPackages('local');
    expect(installed).toHaveLength(1);
    expect(installed[0]).toMatchObject({ name: 'my-skill', version: '1.0.0', path: LIVE_DIR });

    expect(await skillsEntries()).toEqual(['my-skill']);
    // Both endpoints were actually hit over HTTP.
    expect(api.requests).toContain('GET /api/skills/octo/repo/my-skill');
    expect(api.requests).toContain('GET /api/skills/octo/repo/my-skill/download');
  });

  it('reinstalling the same version succeeds and keeps a single backup', async () => {
    api.skills.set(KEY, skillFixture('1.0.0', V1_FILES));
    await installCommand([REF], { local: true });
    await installCommand([REF], { local: true });

    expect(process.exitCode).toBe(0);
    await assertFilesOnDisk(LIVE_DIR, V1_FILES);
    expect(await backupDirs()).toHaveLength(1);
    expect(await getInstalledPackages('local')).toHaveLength(1);
  });

  it('upgrade replaces files wholesale (stale files gone) and backs up the old version', async () => {
    api.skills.set(KEY, skillFixture('1.0.0', V1_FILES));
    await installCommand([REF], { local: true });

    api.skills.set(KEY, skillFixture('2.0.0', V2_FILES));
    await installCommand([REF], { local: true });

    expect(process.exitCode).toBe(0);
    await assertFilesOnDisk(LIVE_DIR, V2_FILES);
    // Dir swap, not merge: v1-only file must be gone from the live dir.
    expect(existsSync(join(LIVE_DIR, 'legacy.md'))).toBe(false);

    const backups = await backupDirs();
    expect(backups).toHaveLength(1);
    await assertFilesOnDisk(join(SKILLS_DIR, backups[0]), V1_FILES);

    const installed = await getInstalledPackages('local');
    expect(installed[0].version).toBe('2.0.0');
    expect(await tmpDirs()).toEqual([]);
  });

  it('keeps exactly one (most recent) backup across repeated upgrades', async () => {
    for (const [version, files] of [['1.0.0', V1_FILES], ['2.0.0', V2_FILES], ['3.0.0', V1_FILES]] as const) {
      api.skills.set(KEY, skillFixture(version, files as SnapshotFile[]));
      await installCommand([REF], { local: true });
    }

    const backups = await backupDirs();
    expect(backups).toHaveLength(1);
    // The kept backup is the immediately-previous version (v2).
    const backupManifest = JSON.parse(
      await readFile(join(SKILLS_DIR, backups[0], '.claude-install.json'), 'utf-8'),
    );
    expect(backupManifest.version).toBe('2.0.0');
  });

  it('rollback restores the previous version, is reversible, and syncs the registry', async () => {
    api.skills.set(KEY, skillFixture('1.0.0', V1_FILES));
    await installCommand([REF], { local: true });
    api.skills.set(KEY, skillFixture('2.0.0', V2_FILES));
    await installCommand([REF], { local: true });

    await rollbackCommand('my-skill', { local: true });

    await assertFilesOnDisk(LIVE_DIR, V1_FILES);
    expect((await getInstalledPackages('local'))[0].version).toBe('1.0.0');
    // The displaced v2 became the (single) backup.
    const backups = await backupDirs();
    expect(backups).toHaveLength(1);
    await assertFilesOnDisk(join(SKILLS_DIR, backups[0]), V2_FILES);

    // Rolling back again returns to v2.
    await rollbackCommand('my-skill', { local: true });
    await assertFilesOnDisk(LIVE_DIR, V2_FILES);
    expect((await getInstalledPackages('local'))[0].version).toBe('2.0.0');
  });

  it('rollback --list shows the backup; rollback with no backup fails clearly', async () => {
    api.skills.set(KEY, skillFixture('1.0.0', V1_FILES));
    await installCommand([REF], { local: true });

    // Fresh install → nothing to roll back to.
    await expect(rollbackCommand('my-skill', { local: true })).rejects.toMatchObject({
      code: 'ERR_NOT_FOUND',
    });

    api.skills.set(KEY, skillFixture('2.0.0', V2_FILES));
    await installCommand([REF], { local: true });

    await rollbackCommand('my-skill', { local: true, list: true });
    const logOutput = consoleLogSpy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(logOutput).toContain('my-skill.bak-');
    expect(logOutput).toContain('v1.0.0');
    // --list must not touch the live install.
    await assertFilesOnDisk(LIVE_DIR, V2_FILES);
  });

  it('uninstall removes the live dir, backups, tmp leftovers, and the registry entry', async () => {
    api.skills.set(KEY, skillFixture('1.0.0', V1_FILES));
    await installCommand([REF], { local: true });
    api.skills.set(KEY, skillFixture('2.0.0', V2_FILES));
    await installCommand([REF], { local: true });
    expect(await backupDirs()).toHaveLength(1);

    await uninstallCommand('my-skill', { local: true });

    expect(await skillsEntries()).toEqual([]);
    expect(await getInstalledPackages('local')).toEqual([]);
  });

  it('kill-mid-install simulation: stale .tmp-* dir is cleaned and the next install succeeds', async () => {
    // Simulate a process killed mid-stage: an orphaned tmp dir with junk.
    const staleDir = join(SKILLS_DIR, 'my-skill.tmp-deadbeefcafe');
    await mkdir(staleDir, { recursive: true });
    await writeFile(join(staleDir, 'half-written.md'), 'partial garbage', 'utf-8');
    // Note: no half-installed live dir exists — staging never touches it.
    expect(existsSync(LIVE_DIR)).toBe(false);

    api.skills.set(KEY, skillFixture('1.0.0', V1_FILES));
    await installCommand([REF], { local: true });

    expect(process.exitCode).toBe(0);
    await assertFilesOnDisk(LIVE_DIR, V1_FILES);
    expect(await tmpDirs()).toEqual([]);
    expect(await skillsEntries()).toEqual(['my-skill']);
  });
});
