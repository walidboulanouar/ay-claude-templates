import chalk from 'chalk';
import { existsSync } from 'fs';
import { join } from 'path';
import { detectManifests, hasAnyManifest, installSkillDependencies } from '../core/dependencies.js';
import { CLIError } from '../utils/errors.js';
import { detectScope, getInstallDir } from '../utils/paths.js';

function sanitizeName(name: string): string {
  const sanitized = name.replace(/[^a-zA-Z0-9_-]/g, '-');
  if (sanitized.includes('..') || sanitized.includes('/')) {
    throw new CLIError(`Invalid skill name: "${name}".`, 'ERR_USAGE');
  }
  return sanitized;
}

/**
 * `ay-claude deps <skill>` (C01) — (re)run dependency detection and install
 * for an already-installed skill. Same core as the post-install flow:
 * package.json → npm (scoped via --prefix, --ignore-scripts),
 * requirements.txt / pyproject.toml → pip (scoped via --target <dir>/.deps).
 *
 * `--yes` installs without prompting (also required in CI / non-TTY contexts,
 * which otherwise deterministically skip).
 */
export async function depsCommand(
  skill: string,
  options: {
    global?: boolean;
    local?: boolean;
    yes?: boolean;
  }
) {
  const scope = options.local ? 'local' : options.global ? 'global' : detectScope();
  const skillName = sanitizeName(skill);
  const skillDir = join(getInstallDir(scope), 'skills', skillName);

  if (!existsSync(skillDir)) {
    throw new CLIError(
      `Skill "${skillName}" is not installed (${scope} scope).`,
      'ERR_NOT_FOUND',
      1,
      'List installed skills with: ay-claude list',
    );
  }

  const manifests = detectManifests(skillDir);
  if (!hasAnyManifest(manifests)) {
    // Explicit command → tell the user (post-install flow stays silent).
    console.log(chalk.yellow(`No dependency manifests found in ${skillName}.`));
    console.log(chalk.dim('  Looked for: package.json, requirements.txt, pyproject.toml'));
    return;
  }

  console.log(chalk.blue(`Checking dependencies for ${skillName} (${scope})...`));
  const outcomes = await installSkillDependencies(skillDir, skillName, { yes: options.yes });

  if (outcomes.some((o) => o.status === 'failed')) {
    process.exitCode = 1;
  }
}
