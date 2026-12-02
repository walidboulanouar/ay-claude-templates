import chalk from 'chalk';
import Table from 'cli-table3';
import type { ContentType } from '../utils/content-info.js';
import { CLIError } from '../utils/errors.js';
import { getAPIClient } from '../core/api-client.js';
import { recordSearch, getSearchSuggestions } from '../core/search-history.js';

export async function searchCommand(
  query: string | undefined,
  options: {
    type?: ContentType;
    category?: string;
    limit?: string;
    format?: 'table' | 'list' | 'json';
  }
) {
  if (!query) {
    throw new CLIError(
      'Please provide a search query.',
      'ERR_USAGE',
      1,
      'Example: ay-claude search "automation" --type skill',
    );
  }

  const apiClient = getAPIClient();
  const limit = parseInt(options.limit || '20', 10);

  const results = await apiClient.search(query, {
    type: options.type,
    category: options.category,
    limit,
  });

  // Record search in history
  await recordSearch(query, results.total, {
    type: options.type,
    category: options.category,
  });

  if (results.items.length === 0) {
    console.log(chalk.yellow(`\nNo results found for "${query}"\n`));

    const suggestions = await getSearchSuggestions(3);
    if (suggestions.length > 0) {
      console.log(chalk.gray('Did you mean:'));
      suggestions.forEach((suggestion) => {
        console.log(chalk.gray(`  - ${suggestion}`));
      });
      console.log();
    } else {
      console.log(chalk.gray('Suggestions:'));
      console.log(chalk.gray('  - Try different keywords'));
      console.log(chalk.gray('  - Check spelling'));
      console.log(chalk.gray('  - Browse by category: ay-claude browse'));
    }
    return;
  }

  if (options.format === 'json') {
    console.log(JSON.stringify(results, null, 2));
    return;
  }

  console.log(chalk.bold(`\nFound ${results.total} result${results.total !== 1 ? 's' : ''} for "${query}"\n`));

  if (options.format === 'table') {
    const table = new Table({
      head: [
        chalk.cyan('Type'),
        chalk.cyan('Name'),
        chalk.cyan('Category'),
        chalk.cyan('Downloads'),
        chalk.cyan('Upvotes'),
      ],
      colWidths: [10, 30, 20, 12, 12],
    });

    results.items.forEach((item: any) => {
      table.push([
        item.type,
        chalk.white(item.name),
        item.category,
        chalk.yellow(item.downloads.toLocaleString()),
        chalk.yellow(item.upvotes.toLocaleString()),
      ]);
    });

    console.log(table.toString());
  } else {
    results.items.forEach((item: any, index: number) => {
      console.log(chalk.bold(`${index + 1}. ${chalk.green(item.name)}`));
      console.log(chalk.gray(`   Type: ${item.type} | Category: ${item.category}`));
      console.log(chalk.gray(`   Downloads: ${item.downloads.toLocaleString()} | Upvotes: ${item.upvotes.toLocaleString()}`));
      console.log(chalk.gray(`   ${item.description.substring(0, 80)}${item.description.length > 80 ? '...' : ''}`));
      console.log();
    });
  }

  console.log(chalk.gray(`\nUse 'ay-claude info <name>' for detailed information`));
  console.log(chalk.gray(`Use 'ay-claude install <name>' to install a package\n`));
}
