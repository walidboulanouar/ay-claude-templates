import chalk from 'chalk';
import { CLIAuthentication, SecureTokenStorage } from '../core/auth.js';

export async function loginCommand() {
  const auth = new CLIAuthentication();
  await auth.login();
  console.log(chalk.green('\nSuccessfully authenticated!'));
  console.log(chalk.gray('You can now use all CLI commands.\n'));
}

export async function logoutCommand() {
  const auth = new CLIAuthentication();
  await auth.logout();
}

export async function whoamiCommand() {
  // getToken renews an access token that is about to expire, so this shows a usable sign-in.
  const token = await SecureTokenStorage.getToken();

  if (!token) {
    console.log(chalk.yellow('Not authenticated. Run "ay-claude login" first.'));
    return;
  }

  const isValid = await SecureTokenStorage.isTokenValid();
  const session = await new CLIAuthentication().checkSession(token.accessToken);

  console.log(chalk.blue('\nAuthentication Status\n'));
  if (session.status === 'ok' && session.login) {
    console.log(chalk.white('GitHub:'), chalk.cyan(`@${session.login}`));
  }
  if (session.status === 'ok' && session.email) {
    console.log(chalk.white('Email:'), chalk.cyan(session.email));
  }
  console.log(chalk.white('User ID:'), chalk.cyan(token.userId));
  console.log(chalk.white('Device ID:'), chalk.cyan(token.deviceId));
  if (session.status === 'revoked') {
    console.log(chalk.white('Status:'), chalk.red('Signed out on the server. Run "ay-claude login" again.'));
  } else {
    console.log(chalk.white('Status:'), isValid ? chalk.green('Valid') : chalk.red('Expired'));
  }
  console.log(chalk.white('Expires:'), chalk.gray(token.expiresAt.toLocaleString()));
  console.log(chalk.white('Scopes:'), chalk.gray(token.scopes.join(', ')));
  if (session.status === 'offline') {
    console.log(chalk.gray('\nCould not reach the server to check the session.'));
  }
  console.log();
}
