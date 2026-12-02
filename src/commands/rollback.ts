import chalk from 'chalk';
import ora from 'ora';
import { readFile } from 'fs/promises';
import { dirname, join } from 'path';
import { refreshCopies } from '../core/agent-targets.js';
import { addToRegistry, getInstalledPackages } from '../core/registry.js';
import { listBackups, restoreLatestBackup } from '../core/transaction.js';
import { CLIError } from '../utils/errors.js';
import { detectScope, getInstallDir } from '../utils/paths.js';

interface InstallManifest {
  name?: string;
  type?: string;
  version?: string;
  commit_sha?: string;
}

async function readManifest(dir: string): Promise<InstallManifest | null> {
  try {
    return JSON.parse(await readFile(join(dir, '.claude-install.json'), 'utf-8'));
  } catch {
    return null;
  }
}

function sanitizeName(name: string): string {
  const sanitized = name.replace(/[^a-zA-Z0-9_-]/g, '-');
  if (sanitized.includes('..') || sanitized.includes('/')) {
    throw new CLIError(`Invalid skill name: "${name}".`, 'ERR_USAGE');
  }
  return sanitized;
}

/**
 * `ay-claude rollback <skill>` — restore the previous version of a skill from
 * its `.bak-<ts>` backup (created automatically on reinstall/update, C02).
 * The current version becomes the new backup, so rollback is reversible.
 *
 * `--list` shows the available backup without restoring anything.
 */
export async function rollbackCommand(
  skill: string,
  options: {
    global?: boolean;
    local?: boolean;
    list?: boolean;
  }
) {
  const scope = options.local ? 'local' : options.global ? 'global' : detectScope();
  const skillName = sanitizeName(skill);
  // A multi-agent install keeps its real copy in the canonical folder, so ask
  // the registry where this skill actually lives.
  const entry = (await getInstalledPackages(scope)).find((p) => p.name === skillName);
  const skillsDir = entry ? dirname(entry.path) : join(getInstallDir(scope), 'skills');

  const backups = await listBackups(skillsDir, skillName);

  if (options.list) {
    if (backups.length === 0) {
      console.log(chalk.yellow(`No backups available for ${skillName} (${scope}).`));
      console.log(chalk.dim('Backups are created when a skill is reinstalled or updated.'));
      return;
    }
    console.log(chalk.blue(`Available backups for ${skillName} (${scope}):`));
    for (const backup of backups) {
      const manifest = await readManifest(backup.path);
      const version = manifest?.version ? `v${manifest.version}` : 'unknown version';
      const when = new Date(backup.timestamp).toISOString();
      console.log(`  ${chalk.green(backup.dirName)}  ${version}  (${when})`);
    }
    console.log(chalk.dim(`Restore with: ay-claude rollback ${skillName}`));
    return;
  }

  if (backups.length === 0) {
    throw new CLIError(
      `No backup available for "${skillName}" (${scope} scope).`,
      'ERR_NOT_FOUND',
      1,
      'Backups are created when a skill is reinstalled or updated. List installs with: ay-claude list',
    );
  }

  const spinner = ora(`Rolling back ${skillName}...`).start();

  try {
    const result = await restoreLatestBackup(skillsDir, skillName);

    const liveDir = join(skillsDir, skillName);
    const manifest = await readManifest(liveDir);

    // Keep the registry in sync with what is now on disk.
    await addToRegistry({
      name: skillName,
      type: manifest?.type || 'skill',
      version: manifest?.version || 'unknown',
      installedAt: new Date().toISOString(),
      path: liveDir,
      scope,
      targets: entry?.targets,
    }, scope);

    // Targets that hold their own copy (no symlink) must follow the rollback.
    if (entry?.targets) {
      await refreshCopies(liveDir, entry.targets);
    }

    const versionLabel = manifest?.version ? `@${manifest.version}` : '';
    spinner.succeed(`Rolled back ${chalk.green(skillName)}${versionLabel}`);
    if (result.newBackupDir) {
      console.log(chalk.dim(`  Previous current version saved as backup — rollback again to undo.`));
    }
  } catch (error) {
    spinner.fail(`Failed to roll back ${skillName}`);
    throw error;
  }
}
