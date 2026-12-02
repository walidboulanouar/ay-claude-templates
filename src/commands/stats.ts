import chalk from 'chalk';
import Table from 'cli-table3';
import { getAPIClient } from '../core/api-client.js';
import { getInstalledPackages } from '../core/registry.js';

export async function statsCommand() {
  console.log(chalk.bold('\nAY Claude CLI - Statistics\n'));
  console.log(chalk.dim('-'.repeat(60)));
  console.log();

  const installed = await getInstalledPackages();

  console.log(chalk.bold('Installed Packages\n'));
  console.log(chalk.gray(`  Total: ${installed.length}`));

  if (installed.length > 0) {
    const byType = installed.reduce((acc, pkg) => {
      acc[pkg.type] = (acc[pkg.type] || 0) + 1;
      return acc;
    }, {} as Record<string, number>);

    const statsTable = new Table({
      head: [chalk.cyan('Type'), chalk.cyan('Count')],
      colWidths: [20, 10],
    });

    Object.entries(byType).forEach(([type, count]) => {
      statsTable.push([type, count.toString()]);
    });

    console.log(statsTable.toString());
  } else {
    console.log(chalk.yellow('  No packages installed'));
  }
  console.log();

  // Platform stats -- best-effort, don't fail the whole command
  try {
    const apiClient = getAPIClient();

    console.log(chalk.bold('Platform Statistics\n'));

    const response = await apiClient.search('', { limit: 1 });
    const total = response.total || 0;
    console.log(chalk.gray(`  Total packages available: ${total.toLocaleString()}`));
    console.log();

    const types = ['skill', 'agent', 'command', 'hook', 'plugin', 'mcp', 'settings'];
    const typeCounts: Record<string, number> = {};

    for (const type of types) {
      try {
        const typeResponse = await apiClient.search('', { type, limit: 1 });
        typeCounts[type] = typeResponse.total || 0;
      } catch {
        typeCounts[type] = 0;
      }
    }

    const platformTable = new Table({
      head: [chalk.cyan('Type'), chalk.cyan('Available')],
      colWidths: [20, 15],
    });

    Object.entries(typeCounts).forEach(([type, count]) => {
      platformTable.push([type, count.toLocaleString()]);
    });

    console.log(platformTable.toString());
  } catch {
    console.log(chalk.yellow('  Unable to fetch platform statistics'));
  }
  console.log();

  console.log(chalk.bold('Tips\n'));
  console.log(chalk.gray('  - Use "ay-claude search" to discover new packages'));
  console.log(chalk.gray('  - Use "ay-claude browse" to explore by category'));
  console.log(chalk.gray('  - Use "ay-claude update" to update installed packages'));
  console.log();
}
