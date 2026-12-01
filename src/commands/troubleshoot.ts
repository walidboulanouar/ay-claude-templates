import chalk from 'chalk';
import { dirname } from 'path';
import { fileURLToPath } from 'url';
import { platform, version as nodeVersion, arch } from 'process';
import { SecureTokenStorage } from '../core/auth.js';
import { getClaudePaths, getPlatformName } from '../utils/paths.js';
import { existsSync } from 'fs';
import { getApiUrl } from '../core/config.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export async function troubleshootCommand() {
  console.log(chalk.bold('\nAY Claude CLI - Troubleshooting Guide\n'));
  console.log(chalk.dim('-'.repeat(60)));
  console.log();

  // Platform information
  console.log(chalk.bold('0. Platform Information\n'));
  console.log(chalk.gray(`  Platform: ${getPlatformName()} (${platform})`));
  console.log(chalk.gray(`  Architecture: ${arch}`));
  console.log(chalk.gray(`  Node.js: ${nodeVersion}`));

  try {
    await import('keytar');
    console.log(chalk.green('  Secure storage available (keytar)'));
  } catch {
    console.log(chalk.yellow('  Secure storage may not be available'));
    if (platform === 'linux') {
      console.log(chalk.yellow('  -> Install libsecret: sudo apt-get install libsecret-1-dev'));
    }
  }
  console.log();

  // Check authentication
  console.log(chalk.bold('1. Authentication Status\n'));
  const token = await SecureTokenStorage.getToken();
  if (token) {
    const isValid = await SecureTokenStorage.isTokenValid();
    console.log(chalk.green('  Token found'));
    console.log(chalk.gray(`  Status: ${isValid ? chalk.green('Valid') : chalk.red('Expired')}`));
    if (!isValid) {
      console.log(chalk.yellow('  -> Run: ay-claude login'));
    }
  } else {
    console.log(chalk.red('  Not authenticated'));
    console.log(chalk.yellow('  -> Run: ay-claude login'));
  }
  console.log();

  // Check installation directories
  console.log(chalk.bold('2. Installation Directories\n'));
  const paths = getClaudePaths();
  console.log(chalk.gray(`  Global: ${paths.global}`));
  console.log(chalk.gray(`  Local:  ${paths.local}`));

  const globalExists = existsSync(paths.global);
  const localExists = existsSync(paths.local);

  console.log(`  Global exists: ${globalExists ? chalk.green('yes') : chalk.yellow('no')}`);
  console.log(`  Local exists:  ${localExists ? chalk.green('yes') : chalk.yellow('no')}`);

  if (!globalExists && !localExists) {
    console.log(chalk.yellow('  -> Run: ay-claude init'));
  }
  console.log();

  // Check installed packages
  console.log(chalk.bold('3. Installed Packages\n'));
  try {
    const { getInstalledPackages } = await import('../core/registry.js');
    const packages = await getInstalledPackages();
    console.log(chalk.gray(`  Total installed: ${packages.length}`));

    if (packages.length > 0) {
      const byType = packages.reduce((acc, pkg) => {
        acc[pkg.type] = (acc[pkg.type] || 0) + 1;
        return acc;
      }, {} as Record<string, number>);

      Object.entries(byType).forEach(([type, count]) => {
        console.log(chalk.gray(`  ${type}: ${count}`));
      });
    } else {
      console.log(chalk.yellow('  No packages installed'));
      console.log(chalk.yellow('  -> Run: ay-claude search "automation"'));
    }
  } catch {
    console.log(chalk.red('  Error reading registry'));
  }
  console.log();

  // Check API configuration
  console.log(chalk.bold('4. API Configuration\n'));
  const apiUrl = await getApiUrl();
  console.log(chalk.gray(`  API URL: ${apiUrl}`));
  console.log(chalk.gray(`  Change with: ay-claude config set api-url <url>`));
  console.log();

  // Common issues and solutions
  console.log(chalk.bold('5. Common Issues & Solutions\n'));

  console.log(chalk.cyan('  Issue: "Not authenticated"'));
  console.log(chalk.gray('  Solution: Run ay-claude login'));
  console.log();

  console.log(chalk.cyan('  Issue: "Package not found"'));
  console.log(chalk.gray('  Solution: Try searching first: ay-claude search "<name>"'));
  console.log(chalk.gray('            Or specify type: ay-claude install <name> --type skill'));
  console.log();

  console.log(chalk.cyan('  Issue: "Rate limit exceeded"'));
  console.log(chalk.gray('  Solution: Wait a few minutes and try again'));
  console.log();

  console.log(chalk.cyan('  Issue: "Package verification failed"'));
  console.log(chalk.gray('  Solution: Package may be corrupted. Try downloading again.'));
  console.log();

  console.log(chalk.bold('More Help\n'));
  console.log(chalk.gray('  Documentation: https://www.ayclaude.com/docs/cli'));
  console.log(chalk.gray('  GitHub Issues: https://github.com/ay-claude/cli/issues'));
  console.log(chalk.gray('  Support: https://github.com/walidboulanouar/ay-claude-templates/issues'));
  console.log();
}
