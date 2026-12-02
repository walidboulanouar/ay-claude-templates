import chalk from 'chalk';
import { calculateHealthScore, displayHealthScore, getSmartRecommendations } from '../core/health-score.js';
import { getAPIClient } from '../core/api-client.js';
import { comparePackages, displayComparison } from '../core/package-comparison.js';
import { checkForUpdates } from '../core/version-management.js';
import { detectScope } from '../utils/paths.js';
import { CLIError } from '../utils/errors.js';
import inquirer from 'inquirer';

export async function healthCommand(packageName: string | undefined, options: { all?: boolean } = {}) {
  const apiClient = getAPIClient();

  if (options.all) {
    const { getInstalledPackages } = await import('../core/registry.js');
    const installed = await getInstalledPackages();

    if (installed.length === 0) {
      console.log(chalk.yellow('\nNo packages installed\n'));
      return;
    }

    console.log(chalk.bold('\nPackage Health Scores\n'));

    for (const pkg of installed) {
      try {
        const searchResult = await apiClient.search(pkg.name, { type: pkg.type, limit: 1 });

        if (searchResult.items && searchResult.items.length > 0) {
          const packageData = searchResult.items[0];
          const health = await calculateHealthScore(packageData, apiClient);

          const badge = health.overall >= 90 ? '++' : health.overall >= 75 ? '+' : health.overall >= 50 ? '~' : '--';
          console.log(`${badge} ${chalk.cyan(pkg.name)}: ${health.overall}/100`);
        }
      } catch {
        console.log(`?  ${chalk.gray(pkg.name)}: Unable to calculate`);
      }
    }
    console.log();
    return;
  }

  if (!packageName) {
    throw new CLIError(
      'Please specify a package name.',
      'ERR_USAGE',
      1,
      'Example: ay-claude health playwright-automation-skill',
    );
  }

  const searchResult = await apiClient.search(packageName, { limit: 1 });

  if (!searchResult.items || searchResult.items.length === 0) {
    throw new CLIError(
      `Package not found: ${packageName}`,
      'ERR_NOT_FOUND',
      1,
      'Search for available packages: ay-claude search <query>',
    );
  }

  const packageData = searchResult.items[0];
  const health = await calculateHealthScore(packageData, apiClient);

  console.log(chalk.bold(`\n${packageData.name}\n`));
  displayHealthScore(health);
}

export async function compareCommand(packageNames: string[]) {
  if (packageNames.length < 2) {
    throw new CLIError(
      'Please specify at least 2 packages to compare.',
      'ERR_USAGE',
      1,
      'Example: ay-claude compare package1 package2',
    );
  }

  const apiClient = getAPIClient();
  const comparison = await comparePackages(packageNames, apiClient);
  displayComparison(comparison);
}

export async function recommendationsCommand(options: { limit?: number }) {
  const apiClient = getAPIClient();

  console.log(chalk.bold('\nSmart Recommendations\n'));
  console.log(chalk.gray('Based on your installed packages...\n'));

  const recommendations = await getSmartRecommendations(apiClient, options.limit || 5);

  if (recommendations.length === 0) {
    console.log(chalk.yellow('No recommendations available\n'));
    return;
  }

  for (let i = 0; i < recommendations.length; i++) {
    const rec = recommendations[i];
    console.log(`${i + 1}. ${chalk.cyan(rec.name)}`);
    console.log(chalk.gray(`   ${rec.description}`));
    console.log(chalk.gray(`   Downloads: ${rec.downloads?.toLocaleString() || 0} | Upvotes: ${rec.upvotes?.toLocaleString() || 0}`));
    console.log();
  }

  console.log(chalk.gray('Install: ay-claude install <package-name>\n'));
}

export async function updatesCommand(options: { install?: boolean }) {
  const scope = detectScope();

  console.log(chalk.bold('\nChecking for Updates\n'));

  const updates = await checkForUpdates(scope);

  if (updates.length === 0) {
    console.log(chalk.green('All packages are up to date\n'));
    return;
  }

  console.log(chalk.yellow(`Found ${updates.length} update(s) available:\n`));

  for (const update of updates) {
    console.log(`  ${chalk.cyan(update.package.name)}`);
    console.log(chalk.gray(`    Current: ${update.package.currentVersion}`));
    console.log(chalk.green(`    Latest:  ${update.latestVersion}`));
    if (update.changelog) {
      console.log(chalk.gray(`    Changes: ${update.changelog.substring(0, 100)}...`));
    }
    console.log();
  }

  if (options.install) {
    const { selected } = await inquirer.prompt([{
      type: 'checkbox',
      name: 'selected',
      message: 'Select packages to update:',
      choices: updates.map((u) => ({
        name: `${u.package.name} (${u.package.currentVersion} -> ${u.latestVersion})`,
        value: u.package.name,
      })),
    }]);

    if (selected.length > 0) {
      const { updateCommand } = await import('./update.js');
      await updateCommand(selected, { global: scope === 'global', local: scope === 'local' });
    }
  } else {
    console.log(chalk.gray('Run "ay-claude updates --install" to update packages\n'));
  }
}
