import { spawn } from 'node:child_process';
import { existsSync } from 'fs';
import { join } from 'path';
import chalk from 'chalk';
import inquirer from 'inquirer';

/**
 * Skill dependency auto-install (C01).
 *
 * After a skill install COMMITS (C02 transaction), we look inside the live
 * skill dir for ecosystem manifests and offer to install its runtime deps:
 *
 *   package.json                    → npm  (Node)
 *   requirements.txt / pyproject.toml → pip  (Python)
 *
 * Principles:
 * - Deps are ADDITIVE. A dependency failure never rolls back the committed
 *   skill install — we warn and print the exact command for a manual retry.
 * - Never global. npm runs with `--prefix <skillDir>` (deps land in
 *   `<skillDir>/node_modules`); pip installs with `--target <skillDir>/.deps`
 *   (add it to PYTHONPATH when running the skill's scripts).
 * - Never hang. Prompts default to NO and are only shown on an interactive
 *   TTY outside CI. `--yes` auto-accepts; `--skip-dependencies` skips.
 * - Supply-chain safety: npm always runs with `--ignore-scripts` (lifecycle
 *   scripts are a known malware vector — this project has been bitten).
 *   Trade-off: packages that need a native build step (node-gyp etc.) may
 *   require a manual `npm install` without the flag; we print how.
 * - No shell. Commands run via spawn() with an argv array — skill paths are
 *   never interpolated into a shell string.
 */

export type Ecosystem = 'node' | 'python';

export interface DetectedManifests {
  /** `package.json` present */
  packageJson: boolean;
  /** `package-lock.json` present (switches npm install → npm ci) */
  packageLock: boolean;
  /** `requirements.txt` present */
  requirementsTxt: boolean;
  /** `pyproject.toml` present */
  pyprojectToml: boolean;
}

export interface EcosystemPlan {
  ecosystem: Ecosystem;
  /** Binary to spawn, e.g. `npm` / `python3` */
  command: string;
  /** argv array — passed to spawn(), never through a shell */
  args: string[];
  /** One-line explanation shown before running */
  note: string;
}

export interface DepInstallOutcome {
  ecosystem: Ecosystem;
  status: 'installed' | 'declined' | 'skipped' | 'failed';
  exitCode?: number;
  /** Exact command to retry manually (set on failure) */
  manualCommand?: string;
}

export interface DepInstallOptions {
  /** Auto-accept all prompts (`--yes`) */
  yes?: boolean;
  /** Never install deps (`--skip-dependencies`) */
  skipDependencies?: boolean;
}

/** Detect which ecosystem manifests exist in an installed skill dir. */
export function detectManifests(skillDir: string): DetectedManifests {
  return {
    packageJson: existsSync(join(skillDir, 'package.json')),
    packageLock: existsSync(join(skillDir, 'package-lock.json')),
    requirementsTxt: existsSync(join(skillDir, 'requirements.txt')),
    pyprojectToml: existsSync(join(skillDir, 'pyproject.toml')),
  };
}

export function hasAnyManifest(manifests: DetectedManifests): boolean {
  return manifests.packageJson || manifests.requirementsTxt || manifests.pyprojectToml;
}

/**
 * Deterministic non-interactive detection: CI env var set (and not "false"/"0")
 * or stdin is not a TTY. In these contexts we NEVER prompt — default is no.
 */
export function isNonInteractive(): boolean {
  const ci = process.env.CI;
  if (ci !== undefined && ci !== '' && ci !== 'false' && ci !== '0') return true;
  return !process.stdin.isTTY;
}

/**
 * npm plan: scoped to the skill dir via --prefix (deps go to
 * `<skillDir>/node_modules`), reproducible via `npm ci` when a lockfile
 * exists, and always `--ignore-scripts` (see module docs for the trade-off).
 */
export function buildNodePlan(skillDir: string, manifests: DetectedManifests): EcosystemPlan {
  const subcommand = manifests.packageLock ? 'ci' : 'install';
  return {
    ecosystem: 'node',
    command: process.platform === 'win32' ? 'npm.cmd' : 'npm',
    args: [subcommand, '--prefix', skillDir, '--ignore-scripts'],
    note: manifests.packageLock
      ? 'package-lock.json found — using `npm ci` for a reproducible install.'
      : 'no lockfile — using `npm install`.',
  };
}

/**
 * pip plan: installs into `<skillDir>/.deps` via --target — never system-wide,
 * never user-global, no venv activation needed. Run the skill's scripts with
 * `PYTHONPATH=<skillDir>/.deps`. Prefers requirements.txt (explicit pins);
 * falls back to installing the skill dir itself when only pyproject.toml exists.
 */
export function buildPythonPlan(skillDir: string, manifests: DetectedManifests): EcosystemPlan {
  const target = join(skillDir, '.deps');
  if (manifests.requirementsTxt) {
    return {
      ecosystem: 'python',
      command: 'python3',
      args: ['-m', 'pip', 'install', '-r', join(skillDir, 'requirements.txt'), '--target', target],
      note: `installing requirements.txt into ${target} (scoped — not system-wide).`,
    };
  }
  return {
    ecosystem: 'python',
    command: 'python3',
    args: ['-m', 'pip', 'install', skillDir, '--target', target],
    note: `installing pyproject.toml project into ${target} (scoped — not system-wide).`,
  };
}

/** Render a plan as a copy-pasteable command for manual retry. */
export function formatManualCommand(plan: EcosystemPlan): string {
  return [plan.command, ...plan.args].join(' ');
}

/** spawn() the plan (argv array, no shell) and resolve with its exit code. */
function runPlan(plan: EcosystemPlan): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(plan.command, plan.args, { stdio: 'inherit' });
    child.on('error', () => resolve(-1)); // e.g. ENOENT — binary not installed
    child.on('close', (code) => resolve(code ?? -1));
  });
}

/** Ask "Install X deps via Y? (y/N)" — inquirer confirm, default NO. */
async function confirmInstall(message: string): Promise<boolean> {
  const { confirmed } = await inquirer.prompt([{
    type: 'confirm',
    name: 'confirmed',
    message,
    default: false,
  }]);
  return Boolean(confirmed);
}

async function runEcosystem(
  plan: EcosystemPlan,
  promptMessage: string,
  options: DepInstallOptions,
): Promise<DepInstallOutcome> {
  const label = plan.ecosystem === 'node' ? 'Node' : 'Python';

  // Consent: --yes wins; non-interactive contexts deterministically decline.
  let accepted: boolean;
  if (options.yes) {
    accepted = true;
  } else if (isNonInteractive()) {
    console.log(chalk.dim(
      `  ${label} dependencies detected — skipping in non-interactive/CI mode. ` +
      `Install later with: ay-claude deps <skill> --yes`,
    ));
    return { ecosystem: plan.ecosystem, status: 'skipped' };
  } else {
    accepted = await confirmInstall(promptMessage);
  }

  if (!accepted) {
    console.log(chalk.dim(`  Skipped ${label} dependencies. Install later with: ay-claude deps <skill>`));
    return { ecosystem: plan.ecosystem, status: 'declined' };
  }

  console.log(chalk.blue(`  Installing ${label} dependencies — ${plan.note}`));
  if (plan.ecosystem === 'node') {
    console.log(chalk.dim(
      '  Running npm with --ignore-scripts (lifecycle scripts disabled for supply-chain safety).\n' +
      '  If a package needs a native build step, rerun the printed command without --ignore-scripts.',
    ));
  }
  console.log(chalk.dim(`  > ${formatManualCommand(plan)}`));

  const exitCode = await runPlan(plan);

  if (exitCode === 0) {
    console.log(chalk.green(`  ${label} dependencies installed.`));
    return { ecosystem: plan.ecosystem, status: 'installed', exitCode };
  }

  // Dependency failure is a WARNING, never a rollback — the skill itself is
  // already committed and fully usable except for its runtime deps.
  const manualCommand = formatManualCommand(plan);
  console.warn(chalk.yellow(
    `  Warning: ${label} dependency install failed (exit code ${exitCode}). ` +
    'The skill itself is installed and was NOT rolled back.',
  ));
  console.warn(chalk.yellow(`  Retry manually with:\n    ${manualCommand}`));
  return { ecosystem: plan.ecosystem, status: 'failed', exitCode, manualCommand };
}

/**
 * Detect manifests in an installed skill dir and (with consent) install its
 * dependencies. Called AFTER the install transaction commits — never throws,
 * never rolls the skill back. Skips silently when no manifest exists.
 */
export async function installSkillDependencies(
  skillDir: string,
  skillName: string,
  options: DepInstallOptions = {},
): Promise<DepInstallOutcome[]> {
  const manifests = detectManifests(skillDir);
  if (!hasAnyManifest(manifests)) return []; // no manifest → completely silent

  if (options.skipDependencies) {
    console.log(chalk.dim(`  Dependency manifests detected in ${skillName} — skipped (--skip-dependencies).`));
    return [];
  }

  const outcomes: DepInstallOutcome[] = [];

  if (manifests.packageJson) {
    outcomes.push(await runEcosystem(
      buildNodePlan(skillDir, manifests),
      `Install Node deps via npm? (${skillName})`,
      options,
    ));
  }

  if (manifests.requirementsTxt || manifests.pyprojectToml) {
    outcomes.push(await runEcosystem(
      buildPythonPlan(skillDir, manifests),
      `Install Python deps via pip? (${skillName})`,
      options,
    ));
  }

  return outcomes;
}
