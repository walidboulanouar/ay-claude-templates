import chalk from 'chalk';
import inquirer from 'inquirer';
import { listBundles, installBundle, getBundle } from '../core/bundles.js';
import { CLIError } from '../utils/errors.js';
import { detectScope } from '../utils/paths.js';
import { installCommand } from './install.js';

export async function bundleCommand(
  action: string,
  bundleId: string | undefined,
  options: {
    global?: boolean;
    local?: boolean;
    list?: boolean;
  } = {}
) {
  if (options.list || action === 'list') {
    const bundles = listBundles();

    console.log(chalk.bold('\nAvailable Bundles\n'));

    for (const bundle of bundles) {
      console.log(chalk.cyan(`  ${bundle.id}`));
      console.log(chalk.white(`    ${bundle.name}`));
      console.log(chalk.gray(`    ${bundle.description}`));
      console.log(chalk.gray(`    Packages: ${bundle.packages.length}`));
      console.log();
    }
    return;
  }

  if (!bundleId) {
    throw new CLIError(
      'Please specify a bundle ID.',
      'ERR_USAGE',
      1,
      'Example: ay-claude bundle install react-dev-stack\nList bundles: ay-claude bundle list',
    );
  }

  const bundle = getBundle(bundleId);
  if (!bundle) {
    throw new CLIError(
      `Bundle not found: ${bundleId}`,
      'ERR_NOT_FOUND',
      1,
      'Use "ay-claude bundle list" to see available bundles.',
    );
  }

  const scope = options.local ? 'local' : options.global ? 'global' : detectScope();

  const { confirm } = await inquirer.prompt([{
    type: 'confirm',
    name: 'confirm',
    message: `Install bundle "${bundle.name}" with ${bundle.packages.length} packages?`,
    default: true,
  }]);

  if (!confirm) {
    console.log(chalk.yellow('Installation cancelled'));
    return;
  }

  await installBundle(bundleId, scope, async (name: string, type: string, opts: any) => {
    await installCommand([name], {
      type,
      version: opts.version,
      global: opts.scope === 'global',
      local: opts.scope === 'local',
      skipDependencies: true,
    });
  });
}
