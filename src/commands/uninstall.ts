import ora from 'ora';
import { rm } from 'fs/promises';
import { dirname } from 'path';
import { getRoots, removeTarget } from '../core/agent-targets.js';
import { lockPath, removeLockEntries } from '../core/lockfile.js';
import { removeFromRegistry, getInstalledPackages } from '../core/registry.js';
import { removeInstallArtifacts } from '../core/transaction.js';
import { CLIError } from '../utils/errors.js';
import { detectScope } from '../utils/paths.js';

export async function uninstallCommand(
  packageName: string,
  options: {
    global?: boolean;
    local?: boolean;
  }
) {
  const scope = options.local ? 'local' : options.global ? 'global' : detectScope();

  const spinner = ora(`Uninstalling ${packageName}...`).start();

  const packages = await getInstalledPackages(scope);
  const pkg = packages.find((p) => p.name === packageName || p.name.includes(packageName));

  if (!pkg) {
    spinner.fail(`Package not found: ${packageName}`);
    throw new CLIError(
      `Package "${packageName}" is not installed.`,
      'ERR_NOT_FOUND',
      1,
      'List installed packages with: ay-claude list',
    );
  }

  spinner.text = `Removing files...`;

  // Links and copies first, then the real copy, so a link never dangles half-way.
  const linked = (pkg.targets ?? []).filter((t) => t.path !== pkg.path);
  for (const target of linked) {
    await removeTarget(target.path);
    await removeInstallArtifacts(dirname(target.path), pkg.name);
  }

  await rm(pkg.path, { recursive: true, force: true });
  // C02: also remove rollback backups (`.bak-*`) and any stale staging dirs
  // (`.tmp-*`) so an uninstall leaves nothing behind.
  await removeInstallArtifacts(dirname(pkg.path), pkg.name);
  await removeFromRegistry(pkg.name, pkg.type, scope);

  try {
    await removeLockEntries(lockPath(scope, getRoots()), pkg.name);
  } catch {
    // A broken lockfile must not block removing files.
  }

  const extra = linked.length > 0 ? ` (and ${linked.length} linked folder${linked.length === 1 ? '' : 's'})` : '';
  spinner.succeed(`Successfully uninstalled ${pkg.name}${extra}`);
}
