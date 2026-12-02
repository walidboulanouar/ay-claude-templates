import chalk from 'chalk';
import { getInstalledPackages } from '../core/registry.js';
import { CLIError } from '../utils/errors.js';
import { detectScope } from '../utils/paths.js';
import { installCommand } from './install.js';

export async function updateCommand(
  packages: string[],
  options: {
    global?: boolean;
    local?: boolean;
    all?: boolean;
  }
) {
  const scope = options.local ? 'local' : options.global ? 'global' : detectScope();

  if (options.all) {
    const installed = await getInstalledPackages(scope);
    if (installed.length === 0) {
      console.log(chalk.gray('No packages installed'));
      return;
    }

    console.log(chalk.blue(`Updating ${installed.length} packages...`));
    for (const pkg of installed) {
      await installCommand([pkg.name], { ...options, type: pkg.type, noAgentPrompt: true });
    }
  } else if (packages.length > 0) {
    for (const pkgName of packages) {
      await installCommand([pkgName], { ...options, noAgentPrompt: true });
    }
  } else {
    throw new CLIError(
      'Please specify packages to update or use --all.',
      'ERR_USAGE',
      1,
      'Example: ay-claude update package-name\n         ay-claude update --all',
    );
  }
}
