import chalk from 'chalk';
import inquirer from 'inquirer';
import Table from 'cli-table3';
import {
  addFavorite,
  removeFavorite,
  getFavorites,
  createCollection,
  getCollections,
} from '../core/favorites.js';
import { getAPIClient } from '../core/api-client.js';
import { CLIError } from '../utils/errors.js';

export async function favoritesCommand(
  action: string,
  packageId: string | undefined,
  options: {
    list?: boolean;
    collections?: boolean;
    add?: boolean;
    remove?: boolean;
    create?: string;
  } = {}
) {
  if (options.list || action === 'list') {
    const favorites = await getFavorites();

    if (favorites.length === 0) {
      console.log(chalk.yellow('\nNo favorites yet\n'));
      console.log(chalk.gray('Add favorites: ay-claude favorite add <package-name>'));
      return;
    }

    console.log(chalk.bold(`\nFavorites (${favorites.length})\n`));

    const table = new Table({
      head: [chalk.cyan('Type'), chalk.cyan('Name'), chalk.cyan('Added')],
      colWidths: [12, 30, 20],
    });

    for (const fav of favorites) {
      const date = new Date(fav.addedAt);
      table.push([
        fav.packageType,
        chalk.white(fav.packageName),
        chalk.gray(date.toLocaleDateString()),
      ]);
    }

    console.log(table.toString());
    console.log();
    return;
  }

  if (options.collections || action === 'collections') {
    const collections = await getCollections();

    if (collections.length === 0) {
      console.log(chalk.yellow('\nNo collections yet\n'));
      console.log(chalk.gray('Create collection: ay-claude favorite create <name>'));
      return;
    }

    console.log(chalk.bold(`\nCollections (${collections.length})\n`));

    for (const collection of collections) {
      console.log(chalk.cyan(`  ${collection.name}`));
      if (collection.description) {
        console.log(chalk.gray(`    ${collection.description}`));
      }
      console.log(chalk.gray(`    Packages: ${collection.packages.length}`));
      console.log();
    }
    return;
  }

  if (options.add || action === 'add') {
    if (!packageId) {
      throw new CLIError(
        'Please specify a package to add.',
        'ERR_USAGE',
        1,
        'Example: ay-claude favorite add playwright-automation-skill',
      );
    }

    const apiClient = getAPIClient();
    const searchResult = await apiClient.search(packageId, { limit: 1 });

    if (!searchResult.items || searchResult.items.length === 0) {
      throw new CLIError(
        `Package not found: ${packageId}`,
        'ERR_NOT_FOUND',
        1,
        'Search for available packages: ay-claude search <query>',
      );
    }

    const pkg = searchResult.items[0];

    const { notes } = await inquirer.prompt([{
      type: 'input',
      name: 'notes',
      message: 'Add notes (optional):',
    }]);

    await addFavorite(pkg.id, pkg.name, pkg.type, notes);
    console.log(chalk.green(`\nAdded ${pkg.name} to favorites\n`));
    return;
  }

  if (options.remove || action === 'remove') {
    if (!packageId) {
      throw new CLIError('Please specify a package ID to remove.', 'ERR_USAGE');
    }

    await removeFavorite(packageId);
    console.log(chalk.green(`\nRemoved ${packageId} from favorites\n`));
    return;
  }

  if (options.create || action === 'create') {
    const name = options.create || packageId;

    if (!name) {
      throw new CLIError('Please specify a collection name.', 'ERR_USAGE');
    }

    const { description, tags } = await inquirer.prompt([
      { type: 'input', name: 'description', message: 'Description (optional):' },
      { type: 'input', name: 'tags', message: 'Tags (comma-separated, optional):' },
    ]);

    const tagArray = tags ? tags.split(',').map((t: string) => t.trim()) : undefined;

    const collection = await createCollection(name, description, tagArray);
    console.log(chalk.green(`\nCreated collection: ${collection.name}\n`));
    return;
  }

  console.log(chalk.bold('\nFavorites & Collections\n'));
  console.log('  list              List all favorites');
  console.log('  collections       List all collections');
  console.log('  add <package>     Add package to favorites');
  console.log('  remove <package>  Remove package from favorites');
  console.log('  create <name>     Create a new collection');
  console.log();
}
