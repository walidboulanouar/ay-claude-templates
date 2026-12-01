import chalk from 'chalk';
import Table from 'cli-table3';
import type { ContentType } from '../utils/content-info.js';
import { getAPIClient } from '../core/api-client.js';

export async function browseCommand(options: {
  type?: ContentType;
  category?: string;
  sort?: 'popular' | 'recent' | 'upvotes' | 'downloads';
  limit?: string;
}) {
  const apiClient = getAPIClient();
  const limit = parseInt(options.limit || '20', 10);

  const results = await apiClient.search('', {
    type: options.type,
    category: options.category,
    sort: options.sort,
    limit,
  });

  if (results.items.length === 0) {
    console.log(chalk.yellow('\nNo content found\n'));
    return;
  }

  const title = options.type
    ? `${options.type.charAt(0).toUpperCase() + options.type.slice(1)}s`
    : 'All Content';

  console.log(chalk.bold(`\n${title} (${results.total} total)\n`));

  const table = new Table({
    head: [
      chalk.cyan('#'),
      chalk.cyan('Name'),
      chalk.cyan('Type'),
      chalk.cyan('Category'),
      chalk.cyan('Downloads'),
      chalk.cyan('Upvotes'),
    ],
    colWidths: [5, 30, 12, 18, 12, 12],
  });

  results.items.forEach((item: any, index: number) => {
    table.push([
      index + 1,
      chalk.white(item.name),
      item.type,
      item.category,
      chalk.yellow(item.downloads.toLocaleString()),
      chalk.yellow(item.upvotes.toLocaleString()),
    ]);
  });

  console.log(table.toString());
  console.log(chalk.gray(`\nUse 'ay-claude info <name>' for details`));
  console.log(chalk.gray(`Use 'ay-claude install <name>' to install\n`));
}
