/**
 * C01: skill dependency auto-install.
 *
 * spawn (npm/pip) and inquirer are mocked — unit tests never run real
 * package managers. Real filesystem (temp dirs) for manifest detection.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import { existsSync } from 'fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
  prompt: vi.fn(),
}));

vi.mock('node:child_process', () => ({ spawn: mocks.spawn }));
vi.mock('inquirer', () => ({ default: { prompt: mocks.prompt } }));

import {
  buildNodePlan,
  buildPythonPlan,
  detectManifests,
  formatManualCommand,
  hasAnyManifest,
  installSkillDependencies,
  isNonInteractive,
} from '../core/dependencies.js';

const NPM_BIN = process.platform === 'win32' ? 'npm.cmd' : 'npm';

let skillDir: string;
let logSpy: ReturnType<typeof vi.spyOn>;
let warnSpy: ReturnType<typeof vi.spyOn>;

const savedCI = process.env.CI;
const savedIsTTY = process.stdin.isTTY;

/** Make spawn() return a fake child that exits with `exitCode` (or errors). */
function stubSpawn(exitCode: number | null, opts: { emitError?: boolean } = {}) {
  mocks.spawn.mockImplementation(() => {
    const child = new EventEmitter();
    setImmediate(() => {
      if (opts.emitError) child.emit('error', new Error('spawn npm ENOENT'));
      else child.emit('close', exitCode);
    });
    return child;
  });
}

function makeInteractive() {
  delete process.env.CI;
  (process.stdin as unknown as { isTTY: boolean }).isTTY = true;
}

function logOutput(): string {
  return logSpy.mock.calls.map((c) => c.map(String).join(' ')).join('\n');
}

function warnOutput(): string {
  return warnSpy.mock.calls.map((c) => c.map(String).join(' ')).join('\n');
}

beforeEach(async () => {
  vi.clearAllMocks();
  skillDir = await mkdtemp(join(tmpdir(), 'ayc-deps-'));
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  // Deterministic default: non-interactive unless a test opts in.
  delete process.env.CI;
  (process.stdin as unknown as { isTTY: boolean | undefined }).isTTY = undefined;
});

afterEach(async () => {
  logSpy.mockRestore();
  warnSpy.mockRestore();
  if (savedCI === undefined) delete process.env.CI;
  else process.env.CI = savedCI;
  (process.stdin as unknown as { isTTY: boolean | undefined }).isTTY = savedIsTTY;
  await rm(skillDir, { recursive: true, force: true });
});

describe('detectManifests matrix', () => {
  it('empty dir → nothing detected', () => {
    const m = detectManifests(skillDir);
    expect(m).toEqual({
      packageJson: false,
      packageLock: false,
      requirementsTxt: false,
      pyprojectToml: false,
    });
    expect(hasAnyManifest(m)).toBe(false);
  });

  it('package.json only', async () => {
    await writeFile(join(skillDir, 'package.json'), '{}');
    const m = detectManifests(skillDir);
    expect(m.packageJson).toBe(true);
    expect(m.packageLock).toBe(false);
    expect(hasAnyManifest(m)).toBe(true);
  });

  it('package.json + package-lock.json', async () => {
    await writeFile(join(skillDir, 'package.json'), '{}');
    await writeFile(join(skillDir, 'package-lock.json'), '{}');
    const m = detectManifests(skillDir);
    expect(m.packageJson).toBe(true);
    expect(m.packageLock).toBe(true);
  });

  it('requirements.txt only', async () => {
    await writeFile(join(skillDir, 'requirements.txt'), 'requests==2.32.3\n');
    const m = detectManifests(skillDir);
    expect(m.requirementsTxt).toBe(true);
    expect(m.packageJson).toBe(false);
    expect(hasAnyManifest(m)).toBe(true);
  });

  it('pyproject.toml only', async () => {
    await writeFile(join(skillDir, 'pyproject.toml'), '[project]\nname = "x"\n');
    const m = detectManifests(skillDir);
    expect(m.pyprojectToml).toBe(true);
    expect(hasAnyManifest(m)).toBe(true);
  });

  it('all manifests present', async () => {
    for (const f of ['package.json', 'package-lock.json', 'requirements.txt', 'pyproject.toml']) {
      await writeFile(join(skillDir, f), 'x');
    }
    const m = detectManifests(skillDir);
    expect(Object.values(m).every(Boolean)).toBe(true);
  });

  it('a lockfile alone (no package.json) does not count as a Node manifest', async () => {
    await writeFile(join(skillDir, 'package-lock.json'), '{}');
    expect(hasAnyManifest(detectManifests(skillDir))).toBe(false);
  });
});

describe('command construction (never global, never a shell string)', () => {
  it('npm ci when package-lock.json exists, scoped with --prefix + --ignore-scripts', async () => {
    await writeFile(join(skillDir, 'package.json'), '{}');
    await writeFile(join(skillDir, 'package-lock.json'), '{}');
    const plan = buildNodePlan(skillDir, detectManifests(skillDir));
    expect(plan.command).toBe(NPM_BIN);
    expect(plan.args).toEqual(['ci', '--prefix', skillDir, '--ignore-scripts']);
  });

  it('npm install when no lockfile, still scoped + --ignore-scripts', async () => {
    await writeFile(join(skillDir, 'package.json'), '{}');
    const plan = buildNodePlan(skillDir, detectManifests(skillDir));
    expect(plan.args).toEqual(['install', '--prefix', skillDir, '--ignore-scripts']);
  });

  it('pip installs requirements.txt into <skillDir>/.deps via --target', async () => {
    await writeFile(join(skillDir, 'requirements.txt'), 'requests\n');
    const plan = buildPythonPlan(skillDir, detectManifests(skillDir));
    expect(plan.command).toBe('python3');
    expect(plan.args).toEqual([
      '-m', 'pip', 'install',
      '-r', join(skillDir, 'requirements.txt'),
      '--target', join(skillDir, '.deps'),
    ]);
  });

  it('pyproject.toml without requirements.txt installs the skill dir itself, still --target scoped', async () => {
    await writeFile(join(skillDir, 'pyproject.toml'), '[project]\nname = "x"\n');
    const plan = buildPythonPlan(skillDir, detectManifests(skillDir));
    expect(plan.args).toEqual([
      '-m', 'pip', 'install',
      skillDir,
      '--target', join(skillDir, '.deps'),
    ]);
  });

  it('requirements.txt wins over pyproject.toml when both exist', async () => {
    await writeFile(join(skillDir, 'requirements.txt'), 'requests\n');
    await writeFile(join(skillDir, 'pyproject.toml'), '[project]\nname = "x"\n');
    const plan = buildPythonPlan(skillDir, detectManifests(skillDir));
    expect(plan.args).toContain('-r');
  });

  it('formatManualCommand renders a copy-pasteable command', async () => {
    await writeFile(join(skillDir, 'package.json'), '{}');
    const plan = buildNodePlan(skillDir, detectManifests(skillDir));
    expect(formatManualCommand(plan)).toBe(`${NPM_BIN} install --prefix ${skillDir} --ignore-scripts`);
  });
});

describe('non-interactive determinism', () => {
  it('isNonInteractive: CI set → true, CI="false"/"0" + TTY → false, no TTY → true', () => {
    process.env.CI = 'true';
    expect(isNonInteractive()).toBe(true);

    (process.stdin as unknown as { isTTY: boolean }).isTTY = true;
    process.env.CI = 'false';
    expect(isNonInteractive()).toBe(false);
    process.env.CI = '0';
    expect(isNonInteractive()).toBe(false);

    delete process.env.CI;
    (process.stdin as unknown as { isTTY: boolean | undefined }).isTTY = undefined;
    expect(isNonInteractive()).toBe(true);
  });

  it('CI mode: never prompts, never spawns, deterministically skips (default no)', async () => {
    process.env.CI = 'true';
    await writeFile(join(skillDir, 'package.json'), '{}');
    await writeFile(join(skillDir, 'requirements.txt'), 'requests\n');

    const outcomes = await installSkillDependencies(skillDir, 'my-skill');

    expect(mocks.prompt).not.toHaveBeenCalled();
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(outcomes.map((o) => o.status)).toEqual(['skipped', 'skipped']);
    expect(logOutput()).toContain('non-interactive/CI');
  });

  it('no TTY (pipes): same deterministic skip, but --yes still installs', async () => {
    await writeFile(join(skillDir, 'package.json'), '{}');

    const skipped = await installSkillDependencies(skillDir, 'my-skill');
    expect(skipped[0].status).toBe('skipped');
    expect(mocks.spawn).not.toHaveBeenCalled();

    stubSpawn(0);
    const installed = await installSkillDependencies(skillDir, 'my-skill', { yes: true });
    expect(mocks.prompt).not.toHaveBeenCalled();
    expect(installed[0].status).toBe('installed');
  });
});

describe('prompting (interactive TTY)', () => {
  it('prompts per ecosystem with default NO; declining runs nothing', async () => {
    makeInteractive();
    mocks.prompt.mockResolvedValue({ confirmed: false });
    await writeFile(join(skillDir, 'package.json'), '{}');
    await writeFile(join(skillDir, 'requirements.txt'), 'requests\n');

    const outcomes = await installSkillDependencies(skillDir, 'my-skill');

    expect(mocks.prompt).toHaveBeenCalledTimes(2);
    const questions = mocks.prompt.mock.calls.map((c) => (c[0] as Array<Record<string, unknown>>)[0]);
    expect(questions[0].message).toContain('Install Node deps via npm?');
    expect(questions[1].message).toContain('Install Python deps via pip?');
    for (const q of questions) {
      expect(q.type).toBe('confirm');
      expect(q.default).toBe(false); // (y/N)
    }
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(outcomes.map((o) => o.status)).toEqual(['declined', 'declined']);
  });

  it('accepting the prompt spawns the scoped install and reports --ignore-scripts', async () => {
    makeInteractive();
    mocks.prompt.mockResolvedValue({ confirmed: true });
    stubSpawn(0);
    await writeFile(join(skillDir, 'package.json'), '{}');

    const outcomes = await installSkillDependencies(skillDir, 'my-skill');

    expect(outcomes).toEqual([{ ecosystem: 'node', status: 'installed', exitCode: 0 }]);
    expect(mocks.spawn).toHaveBeenCalledWith(
      NPM_BIN,
      ['install', '--prefix', skillDir, '--ignore-scripts'],
      { stdio: 'inherit' },
    );
    // Security messaging: user is told scripts are disabled and why.
    expect(logOutput()).toContain('--ignore-scripts');
    expect(logOutput()).toContain('supply-chain');
  });

  it('--yes skips the prompt even on a TTY', async () => {
    makeInteractive();
    stubSpawn(0);
    await writeFile(join(skillDir, 'requirements.txt'), 'requests\n');

    const outcomes = await installSkillDependencies(skillDir, 'my-skill', { yes: true });

    expect(mocks.prompt).not.toHaveBeenCalled();
    expect(outcomes[0].status).toBe('installed');
    expect(mocks.spawn).toHaveBeenCalledWith('python3', expect.arrayContaining(['--target']), { stdio: 'inherit' });
  });
});

describe('skip paths', () => {
  it('no manifest → completely silent no-op (no prompt, no spawn, no output)', async () => {
    await writeFile(join(skillDir, 'SKILL.md'), '# skill');

    const outcomes = await installSkillDependencies(skillDir, 'my-skill', { yes: true });

    expect(outcomes).toEqual([]);
    expect(mocks.prompt).not.toHaveBeenCalled();
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(logSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('--skip-dependencies skips even with manifests and --yes', async () => {
    await writeFile(join(skillDir, 'package.json'), '{}');

    const outcomes = await installSkillDependencies(skillDir, 'my-skill', {
      yes: true,
      skipDependencies: true,
    });

    expect(outcomes).toEqual([]);
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(logOutput()).toContain('--skip-dependencies');
  });
});

describe('failure handling (deps are additive — never roll back the skill)', () => {
  it('non-zero exit → warning + exact manual command; skill files stay on disk', async () => {
    stubSpawn(1);
    await writeFile(join(skillDir, 'SKILL.md'), '# committed skill');
    await writeFile(join(skillDir, 'package.json'), '{}');
    await writeFile(join(skillDir, 'package-lock.json'), '{}');

    const outcomes = await installSkillDependencies(skillDir, 'my-skill', { yes: true });

    expect(outcomes).toEqual([{
      ecosystem: 'node',
      status: 'failed',
      exitCode: 1,
      manualCommand: `${NPM_BIN} ci --prefix ${skillDir} --ignore-scripts`,
    }]);
    expect(warnOutput()).toContain('NOT rolled back');
    expect(warnOutput()).toContain(`${NPM_BIN} ci --prefix ${skillDir} --ignore-scripts`);
    // The committed install is untouched.
    expect(existsSync(join(skillDir, 'SKILL.md'))).toBe(true);
    expect(await readFile(join(skillDir, 'SKILL.md'), 'utf-8')).toBe('# committed skill');
  });

  it('spawn error (binary missing, ENOENT) → failed outcome with manual command, no throw', async () => {
    stubSpawn(null, { emitError: true });
    await writeFile(join(skillDir, 'requirements.txt'), 'requests\n');

    const outcomes = await installSkillDependencies(skillDir, 'my-skill', { yes: true });

    expect(outcomes[0].status).toBe('failed');
    expect(outcomes[0].manualCommand).toContain('python3 -m pip install -r');
    expect(warnOutput()).toContain('Retry manually');
  });

  it('a Node failure does not stop the Python install from running', async () => {
    let call = 0;
    mocks.spawn.mockImplementation(() => {
      const child = new EventEmitter();
      const code = call++ === 0 ? 1 : 0; // npm fails, pip succeeds
      setImmediate(() => child.emit('close', code));
      return child;
    });
    await writeFile(join(skillDir, 'package.json'), '{}');
    await writeFile(join(skillDir, 'requirements.txt'), 'requests\n');

    const outcomes = await installSkillDependencies(skillDir, 'my-skill', { yes: true });

    expect(outcomes.map((o) => [o.ecosystem, o.status])).toEqual([
      ['node', 'failed'],
      ['python', 'installed'],
    ]);
  });
});

describe('deps command (ay-claude deps <skill>)', () => {
  // Redirect the install root into a temp dir, like the e2e suites do.
  it('errors clearly when the skill is not installed; reports when no manifests exist; sets exitCode on failure', async () => {
    vi.resetModules();
    const base = await mkdtemp(join(tmpdir(), 'ayc-deps-cmd-'));
    vi.doMock('../utils/paths.js', async (importOriginal) => {
      const actual = await importOriginal<typeof import('../utils/paths.js')>();
      return {
        ...actual,
        detectScope: () => 'local' as const,
        getInstallDir: () => base,
      };
    });
    const { depsCommand } = await import('../commands/deps.js');
    const savedExitCode = process.exitCode;

    try {
      // Not installed → ERR_NOT_FOUND
      await expect(depsCommand('ghost-skill', { local: true })).rejects.toMatchObject({
        code: 'ERR_NOT_FOUND',
      });

      // Installed but no manifests → explicit message (not silent for the command)
      const bare = join(base, 'skills', 'bare-skill');
      await mkdir(bare, { recursive: true });
      await writeFile(join(bare, 'SKILL.md'), '# bare');
      await depsCommand('bare-skill', { local: true });
      expect(logOutput()).toContain('No dependency manifests found');
      expect(mocks.spawn).not.toHaveBeenCalled();

      // Manifest + failing npm → warns and sets a non-zero exit code
      const withDeps = join(base, 'skills', 'dep-skill');
      await mkdir(withDeps, { recursive: true });
      await writeFile(join(withDeps, 'package.json'), '{}');
      stubSpawn(7);
      process.exitCode = 0;
      await depsCommand('dep-skill', { local: true, yes: true });
      expect(process.exitCode).toBe(1);
      expect(warnOutput()).toContain('exit code 7');
    } finally {
      process.exitCode = savedExitCode ?? 0;
      vi.doUnmock('../utils/paths.js');
      await rm(base, { recursive: true, force: true });
    }
  });
});
