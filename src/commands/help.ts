import chalk from 'chalk';
import { Command } from 'commander';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export function helpCommand(command?: string) {
  if (command) {
    // Show help for specific command
    showCommandHelp(command);
  } else {
    // Show general help
    showGeneralHelp();
  }
}

function showGeneralHelp() {
  console.log(chalk.bold('\n📚 AY Claude CLI - Complete Guide\n'));
  console.log(chalk.dim('─'.repeat(60)));
  console.log();

  console.log(chalk.bold('🔐 Authentication\n'));
  console.log(chalk.gray('  ay-claude login              Authenticate with platform'));
  console.log(chalk.gray('  ay-claude logout             Remove stored credentials'));
  console.log(chalk.gray('  ay-claude whoami             Show current auth status'));
  console.log();

  console.log(chalk.bold('🔍 Discovery\n'));
  console.log(chalk.gray('  ay-claude search <query>     Search all content types'));
  console.log(chalk.gray('  ay-claude browse              Browse all content'));
  console.log(chalk.gray('  ay-claude info <name>         Get detailed information'));
  console.log();

  console.log(chalk.bold('📦 Installation\n'));
  console.log(chalk.gray('  ay-claude install <name>      Install a package'));
  console.log(chalk.gray('  ay-claude list                List installed packages'));
  console.log(chalk.gray('  ay-claude update              Update packages'));
  console.log(chalk.gray('  ay-claude uninstall <name>    Remove a package'));
  console.log();

  console.log(chalk.bold('🧭 Agents and lockfile\n'));
  console.log(chalk.gray('  ayc agents                    List detected agents and their folders'));
  console.log(chalk.gray('  ayc add owner/repo@skill -a cursor codex   Install for chosen agents'));
  console.log(chalk.gray('  ayc add owner/repo            List the installable skills in a repo'));
  console.log(chalk.gray('  ayc use owner/repo@skill      Print the audited SKILL.md, no install'));
  console.log(chalk.gray('  ayc install --frozen          Install exactly ayc-lock.json'));
  console.log(chalk.gray('  ayc import skills-lock.json   Map a skills.sh lockfile to audited skills'));
  console.log();

  console.log(chalk.bold('🛡️  Safety\n'));
  console.log(chalk.gray('  ayc audit                     Check every installed skill in every agent'));
  console.log(chalk.gray('  ayc restore <skill>           Reinstall the locked copy of a skill that changed'));
  console.log(chalk.gray('  ayc lint <path>               Check a SKILL.md or folder before you share it'));
  console.log(chalk.gray('  ayc find <query>              Find skills (same as discover)'));
  console.log();

  console.log(chalk.bold('📋 Content Types\n'));
  console.log(chalk.gray('  • Skills    📦  - Claude extensions with SKILL.md'));
  console.log(chalk.gray('  • Agents    🤖  - Pre-configured AI assistants'));
  console.log(chalk.gray('  • Commands  ⚡  - Custom slash commands'));
  console.log(chalk.gray('  • Hooks     🪝  - Event-driven scripts'));
  console.log(chalk.gray('  • Plugins   🧩  - Extension bundles'));
  console.log(chalk.gray('  • MCPs      🔌  - Model Context Protocol servers'));
  console.log(chalk.gray('  • Settings  ⚙️   - Configuration presets'));
  console.log();

  console.log(chalk.bold('💡 Examples\n'));
  console.log(chalk.green('  # Search for automation tools'));
  console.log(chalk.gray('  ay-claude search "automation"'));
  console.log();
  console.log(chalk.green('  # Install a skill'));
  console.log(chalk.gray('  ay-claude install playwright-automation-skill'));
  console.log();
  console.log(chalk.green('  # Get detailed info'));
  console.log(chalk.gray('  ay-claude info playwright-automation-skill'));
  console.log();
  console.log(chalk.green('  # Browse all agents'));
  console.log(chalk.gray('  ay-claude browse --type agent'));
  console.log();

  console.log(chalk.bold('📖 Documentation\n'));
  console.log(chalk.gray('  Visit: https://www.ayclaude.com/docs/cli'));
  console.log(chalk.gray('  Run: ay-claude help <command> for command-specific help'));
  console.log();

  console.log(chalk.bold('🆘 Troubleshooting\n'));
  console.log(chalk.gray('  Run: ay-claude troubleshoot'));
  console.log(chalk.gray('  Or visit: https://www.ayclaude.com/docs/cli/troubleshooting'));
  console.log();
}

function showCommandHelp(command: string) {
  const helpTexts: Record<string, string> = {
    install: `
${chalk.bold('📦 Install Command')}

${chalk.cyan('Usage:')}
  ay-claude install <package-name> [options]

${chalk.cyan('Options:')}
  -g, --global          Install globally in ~/.claude
  -l, --local           Install locally in ./.claude
  -t, --type <type>     Specify content type
  --version <version>    Install specific version

${chalk.cyan('Examples:')}
  ay-claude install playwright-automation-skill
  ay-claude install code-review-agent --type agent
  ay-claude install my-skill --version 1.2.0
  ay-claude install skill-1 skill-2 --local

${chalk.cyan('Content Types:')}
  skill, agent, command, hook, plugin, mcp, settings
`,

    search: `
${chalk.bold('🔍 Search Command')}

${chalk.cyan('Usage:')}
  ay-claude search <query> [options]

${chalk.cyan('Options:')}
  -t, --type <type>         Filter by content type
  -c, --category <cat>      Filter by category
  --limit <number>          Limit results (default: 20)
  --format <format>         Output format: table, list, json

${chalk.cyan('Examples:')}
  ay-claude search "automation"
  ay-claude search "testing" --type skill
  ay-claude search "data" --category "Data Analysis"
  ay-claude search "api" --format json

${chalk.cyan('Tips:')}
  • Use quotes for multi-word queries
  • Combine filters for precise results
  • Use --format json for scripting
`,

    audit: `
${chalk.bold('🛡️  Audit Command')}

${chalk.cyan('Usage:')}
  ayc audit [options]

${chalk.cyan('Options:')}
  --json                Print machine-readable output
  --no-fail             Always exit 0, even when something is flagged
  --offline             Do not call the API (uses the saved list if there is one)

${chalk.cyan('Checks:')}
  • Every skill in every detected agent's project and global folders, and ~/.claude/plugins
  • Files that changed since install (skills in ayc-lock.json): fix with ayc restore <skill>
  • Skills AY Claude has revoked: fix with ayc remove <skill>
  • Known-bad files: Windows, Linux or macOS binaries (by content, not name), an executable
    next to libcurl.dll (the TrojanPony kit), .dll .exe .scr .bat .cmd .ps1 files, and hidden
    characters in SKILL.md

${chalk.cyan('Exit code:')}
  0 when clean, 1 when anything is flagged

${chalk.cyan('Privacy:')}
  Files are read on this machine only. The CLI downloads the public revocation list;
  it sends no skill names or file contents.
`,

    restore: `
${chalk.bold('♻️  Restore Command')}

${chalk.cyan('Usage:')}
  ayc restore <skill> [options]

${chalk.cyan('Options:')}
  -g, --global          Use the global lockfile (~/.ayc/lock.json)
  -l, --local           Use the project lockfile (ayc-lock.json)

Reinstalls the snapshot the lockfile pins, for the same agents. Refuses a revoked skill.

${chalk.cyan('Examples:')}
  ayc restore my-skill
  ayc restore octo/repo@my-skill --global
`,

    lint: `
${chalk.bold('🧹 Lint Command')}

${chalk.cyan('Usage:')}
  ayc lint <path to SKILL.md or skill folder> [--json]

${chalk.cyan('Checks (offline):')}
  • Header: name and description present, name 64 characters or fewer, description 1024 or fewer
  • name uses lowercase letters, numbers and hyphens, and matches the folder name
  • Relative links in the body point to files that exist
  • The same known-bad file rules as ayc audit

Exit code 1 when there is an error.
`,

    info: `
${chalk.bold('ℹ️  Info Command')}

${chalk.cyan('Usage:')}
  ay-claude info <package-name> [options]

${chalk.cyan('Options:')}
  -t, --type <type>     Specify content type

${chalk.cyan('Examples:')}
  ay-claude info playwright-automation-skill
  ay-claude info code-review-agent --type agent

${chalk.cyan('Shows:')}
  • Detailed package information
  • Version history
  • Installation instructions
  • Usage examples (for commands)
  • Compatibility (for plugins)
  • Documentation links
`,

    browse: `
${chalk.bold('📚 Browse Command')}

${chalk.cyan('Usage:')}
  ay-claude browse [options]

${chalk.cyan('Options:')}
  -t, --type <type>         Filter by content type
  -c, --category <cat>      Filter by category
  --sort <sort>             Sort: popular, recent, upvotes, downloads
  --limit <number>          Limit results (default: 20)

${chalk.cyan('Examples:')}
  ay-claude browse
  ay-claude browse --type agent
  ay-claude browse --category "Development Tools"
  ay-claude browse --sort popular --limit 50
`,
  };

  const help = helpTexts[command];
  if (help) {
    console.log(help);
  } else {
    console.log(chalk.red(`\nNo help available for command: ${command}\n`));
    console.log(chalk.gray('Available commands: install, search, info, browse, list, update, uninstall, audit, restore, lint'));
  }
}
