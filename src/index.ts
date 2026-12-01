#!/usr/bin/env node

import { Command } from 'commander';
import chalk from 'chalk';
import { installCommand } from './commands/install.js';
import { depsCommand } from './commands/deps.js';
import { useCommand } from './commands/use.js';
import { agentsCommand } from './commands/agents.js';
import { importCommand } from './commands/import.js';
import { auditCommand } from './commands/audit.js';
import { restoreCommand } from './commands/restore.js';
import { lintCommand } from './commands/lint.js';
import { listCommand } from './commands/list.js';
import { discoverCommand } from './commands/discover.js';
import { searchCommand } from './commands/search.js';
import { uninstallCommand } from './commands/uninstall.js';
import { rollbackCommand } from './commands/rollback.js';
import { infoCommand } from './commands/info.js';
import { updateCommand } from './commands/update.js';
import { initCommand } from './commands/init.js';
import { loginCommand, logoutCommand, whoamiCommand } from './commands/auth.js';
import { browseCommand } from './commands/browse.js';
import { helpCommand } from './commands/help.js';
import { troubleshootCommand } from './commands/troubleshoot.js';
import { statsCommand } from './commands/stats.js';
import { bundleCommand } from './commands/bundle.js';
import { favoritesCommand } from './commands/favorites.js';
import { healthCommand, compareCommand, recommendationsCommand, updatesCommand } from './commands/advanced-features.js';
import { workspaceCommand, templateCommand, searchHistoryCommand } from './commands/workspace-features.js';
import { pushCommand } from './commands/push.js';
import { configCommand } from './commands/config.js';
import { checkUpdate } from './utils/update-notifier.js';
import { handleError, setVerbose } from './utils/errors.js';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const packageJson = JSON.parse(readFileSync(join(__dirname, '../package.json'), 'utf-8'));

const program = new Command();

// Check for updates
checkUpdate();

program
  .name('ay-claude')
  .description('CLI for discovering, installing, and publishing Claude Skills')
  .version(packageJson.version || '1.0.0')
  .option('--verbose', 'Show full error details and stack traces')
  .addHelpCommand(false);

// Wire up --verbose before any command runs
program.hook('preAction', () => {
  if (program.opts().verbose) {
    setVerbose(true);
  }
});

// Auth commands
program
  .command('login')
  .description('Authenticate with AY Claude Platform')
  .action(loginCommand);

program
  .command('logout')
  .description('Log out and remove stored credentials')
  .action(logoutCommand);

program
  .command('whoami')
  .description('Show current authentication status')
  .action(whoamiCommand);

// Init command
program
  .command('init [name]')
  .description('Create a new skill folder (init my-skill), or set up the CLI folders with no name')
  .option('-g, --global', 'Initialize globally in ~/.claude')
  .option('-l, --local', 'Initialize locally in ./.claude')
  .action(initCommand);

// Install command (with 'add' alias)
program
  .command('install [packages...]')
  .alias('i')
  .alias('add')
  .description('Install skills from the marketplace or local path')
  .option('-g, --global', 'Install globally in ~/.claude')
  .option('-l, --local', 'Install locally in ./.claude (default)')
  .option('-t, --type <type>', 'Content type: skill, agent, command, hook, plugin, mcp, settings')
  .option('--version <version>', 'Install specific version')
  .option('--skip-dependencies', 'Skip installing dependencies')
  .option('-y, --yes', 'Install detected dependencies without prompting')
  .option('-a, --agent <id...>', 'Install for these agents (repeatable). Default: Claude Code. List ids: ayc agents --all')
  .option('--all-agents', 'Install for every supported agent')
  .option('--frozen', 'Install exactly what ayc-lock.json says; fail on any commit or hash mismatch')
  .action(installCommand);

// Use command: print an audited SKILL.md without installing
program
  .command('use <skill>')
  .description('Print the audited SKILL.md of owner/repo@skill to stdout without installing')
  .option('-a, --agent <id...>', 'Accepted for parity with add; the output is the same for every agent')
  .action(useCommand);

// Agents command
program
  .command('agents')
  .description('List detected agents and their skills folders')
  .option('--all', 'List every supported agent, not only detected ones')
  .option('--json', 'Print machine-readable output')
  .action(agentsCommand);

// Import command
program
  .command('import <file>')
  .description('Map a skills.sh skills-lock.json to audited AY Claude skills in ayc-lock.json')
  .option('-g, --global', 'Write the global lockfile (~/.ayc/lock.json)')
  .option('-l, --local', 'Write the project lockfile (ayc-lock.json, default)')
  .option('-a, --agent <id...>', 'Agents to record for the imported skills (default: claude-code)')
  .option('--all-agents', 'Record every supported agent')
  .action(importCommand);

// Audit command: check every installed skill in every agent
program
  .command('audit')
  .description('Check every installed skill in every agent for known-bad files, edits since install and revocations')
  .option('--json', 'Print machine-readable output')
  .option('--no-fail', 'Always exit 0, even when something is flagged')
  .option('--offline', 'Do not call the API (uses the saved revocation list if there is one)')
  .action(auditCommand);

// Restore command: put a locked skill back
program
  .command('restore <skill>')
  .description('Reinstall the locked snapshot of a skill that changed on disk')
  .option('-g, --global', 'Look in the global lockfile (~/.ayc/lock.json)')
  .option('-l, --local', 'Look in the project lockfile (ayc-lock.json)')
  .action(restoreCommand);

// Lint command: offline checks of one skill
program
  .command('lint <path>')
  .description('Check a SKILL.md or skill folder: header, name, description, links and known-bad files (offline)')
  .option('--json', 'Print machine-readable output')
  .action(lintCommand);

// Deps command (C01) — (re)run dependency detection/install for a skill
program
  .command('deps <skill>')
  .description('Detect and install a skill\'s Node/Python dependencies (npm/pip, scoped to the skill dir)')
  .option('-g, --global', 'Look in global location (~/.claude)')
  .option('-l, --local', 'Look in local location (./.claude)')
  .option('-y, --yes', 'Install without prompting (required in CI/non-TTY)')
  .action(depsCommand);

// Push command
program
  .command('push')
  .description('Publish a skill to the marketplace')
  .action(pushCommand);

// Config command
program
  .command('config <action> [args...]')
  .description('Get or set CLI configuration')
  .action(configCommand);

// List command
program
  .command('list')
  .alias('ls')
  .description('List installed packages')
  .option('-g, --global', 'List globally installed packages')
  .option('-l, --local', 'List locally installed packages')
  .option('-t, --type <type>', 'Filter by content type')
  .option('--format <format>', 'Output format: table, list, json', 'list')
  .action(listCommand);

program
  .command('discover <query>')
  .alias('find')
  .description('Find skills with source links and per-catalog usage counts')
  .option('--source <catalog>', 'ay, skills.sh or all', 'ay')
  .option('--limit <number>', 'Maximum results per catalog', '5')
  .option('--json', 'Print machine-readable results')
  .action(discoverCommand);

// Search command
program
  .command('search [query]')
  .alias('s')
  .description('Search the AY Claude marketplace')
  .option('-t, --type <type>', 'Filter by content type')
  .option('-c, --category <category>', 'Filter by category')
  .option('--limit <number>', 'Limit results', '20')
  .option('--format <format>', 'Output format: table, list, json', 'list')
  .action(searchCommand);

// Browse command
program
  .command('browse')
  .alias('b')
  .description('Browse all available content')
  .option('-t, --type <type>', 'Filter by content type')
  .option('-c, --category <category>', 'Filter by category')
  .option('--sort <sort>', 'Sort: popular, recent, upvotes, downloads', 'popular')
  .option('--limit <number>', 'Limit results', '20')
  .action(browseCommand);

// Uninstall command
program
  .command('uninstall <package>')
  .alias('remove')
  .alias('rm')
  .description('Uninstall a package')
  .option('-g, --global', 'Uninstall from global location')
  .option('-l, --local', 'Uninstall from local location')
  .action(uninstallCommand);

// Rollback command
program
  .command('rollback <skill>')
  .description('Restore the previous version of a skill from its backup')
  .option('-g, --global', 'Roll back in global location')
  .option('-l, --local', 'Roll back in local location')
  .option('--list', 'List available backups without restoring')
  .action(rollbackCommand);

// Info command
program
  .command('info <package>')
  .description('Show detailed information about a package')
  .option('-t, --type <type>', 'Specify content type')
  .action(infoCommand);

// Help command
program
  .command('help [command]')
  .description('Show help for commands')
  .action(helpCommand);

// Troubleshoot command
program
  .command('troubleshoot')
  .alias('debug')
  .description('Run diagnostics and troubleshooting guide')
  .action(troubleshootCommand);

// Stats command
program
  .command('stats')
  .description('Show CLI and platform statistics')
  .action(statsCommand);

// Update command
program
  .command('update [packages...]')
  .alias('upgrade')
  .description('Update installed packages')
  .option('-g, --global', 'Update globally installed packages')
  .option('-l, --local', 'Update locally installed packages')
  .option('-a, --all', 'Update all packages')
  .action(updateCommand);

// Bundle command
program
  .command('bundle <action> [bundleId]')
  .description('Install curated package bundles')
  .option('-g, --global', 'Install globally')
  .option('-l, --local', 'Install locally')
  .option('--list', 'List available bundles')
  .action(bundleCommand);

// Favorites command
program
  .command('favorite <action> [packageId]')
  .alias('fav')
  .description('Manage favorite packages and collections')
  .option('--list', 'List favorites')
  .option('--collections', 'List collections')
  .option('--add', 'Add to favorites')
  .option('--remove', 'Remove from favorites')
  .option('--create <name>', 'Create collection')
  .action(favoritesCommand);

// Health command
program
  .command('health [package]')
  .description('Show package health scores')
  .option('--all', 'Show health for all installed packages')
  .action(healthCommand);

// Compare command
program
  .command('compare <packages...>')
  .description('Compare similar packages side-by-side')
  .action(compareCommand);

// Recommendations command
program
  .command('recommendations')
  .alias('recs')
  .description('Get smart package recommendations')
  .option('--limit <number>', 'Limit results', '5')
  .action(recommendationsCommand);

// Updates check command
program
  .command('updates')
  .description('Check for available package updates')
  .option('--install', 'Install available updates')
  .action(updatesCommand);

// Search history command
program
  .command('search-history')
  .alias('history')
  .description('View search history and suggestions')
  .action(searchHistoryCommand);

// Workspace command
program
  .command('workspace <action> [workspaceId]')
  .description('Manage team workspaces')
  .option('--list', 'List workspaces')
  .option('--create <name>', 'Create workspace')
  .option('--sync', 'Sync workspace')
  .action(workspaceCommand);

// Template command
program
  .command('template <action> [templateId]')
  .description('Create packages from templates')
  .option('--list', 'List templates')
  .option('--create <id>', 'Create from template')
  .action(templateCommand);

// Error handling for unknown commands
program.on('command:*', () => {
  console.error(chalk.red(`Invalid command: ${program.args.join(' ')}`));
  console.error(`See 'ay-claude --help' for available commands.`);
  process.exit(1);
});

// Parse arguments with top-level error handler
async function main() {
  try {
    await program.parseAsync(process.argv);

    // Show help if no command provided
    if (!process.argv.slice(2).length) {
      helpCommand();
    }
  } catch (error) {
    handleError(error);
  }
}

main();
