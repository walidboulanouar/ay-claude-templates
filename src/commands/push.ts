import chalk from 'chalk';
import ora from 'ora';
import { getAPIClient } from '../core/api-client.js';
import { SecureTokenStorage, CLIAuthentication } from '../core/auth.js';
import {
  MY_SKILLS_URL,
  describeResult,
  parseGithubRemote,
  readOriginUrl,
  unpushedWork,
  waitForAudit,
} from '../core/publish.js';
import { CLIError } from '../utils/errors.js';

// Push command -- publish the skills in the current GitHub repository.
//
// Publishing is by GitHub repository only. This sends the address of the
// repository (the `origin` remote) to the marketplace. The server audits the
// exact commit at the head of the default branch on GitHub, not your local
// files, and a skill that passes waits for an admin to approve it.
export async function pushCommand() {
  const cwd = process.cwd();

  const remote = readOriginUrl(cwd);
  if (!remote) {
    throw new CLIError(
      'This folder is not a git repository with an "origin" remote.',
      'ERR_NOT_FOUND',
      1,
      'Publishing is by GitHub repository. Run it from your repository, after "git remote add origin https://github.com/<you>/<repo>".',
    );
  }
  const repo = parseGithubRemote(remote);
  if (!repo) {
    throw new CLIError(
      `The "origin" remote is not a GitHub repository (${remote}).`,
      'ERR_INVALID_INPUT',
      1,
      'Only github.com repositories can be published.',
    );
  }

  console.log(chalk.blue(`Publishing ${repo.owner}/${repo.repo}`));
  const notes = unpushedWork(cwd);
  for (const note of notes) console.log(chalk.yellow(note));
  if (notes.length > 0) {
    console.log(chalk.yellow('The audit reads what is on GitHub. Push first if you want these changes included.'));
  }

  // Require auth
  const token = await SecureTokenStorage.getToken();
  const isValid = token && (await SecureTokenStorage.isTokenValid());
  if (!isValid) {
    console.log(chalk.yellow('\nAuthentication required to push skills.\n'));
    const auth = new CLIAuthentication();
    await auth.login();
  }

  const apiClient = getAPIClient();
  const spinner = ora(`Submitting ${repo.url}...`).start();
  let job;
  try {
    job = await apiClient.submitRepo(repo.url);
  } catch (err) {
    spinner.fail('Submission failed');
    throw err;
  }
  spinner.text = `Queued commit ${job.commit_sha.slice(0, 7)}. Waiting for the audit...`;

  const submission = await waitForAudit(async () => (await apiClient.getMySkills()).submissions, job.job_id, {
    onTick: (s) => {
      if (s?.job_state === 'processing') spinner.text = 'Auditing the repository...';
      else if (s?.job_state === 'retrying') spinner.text = 'The audit hit a temporary problem. Trying again...';
    },
  });

  if (!submission) {
    spinner.warn('The audit is still running.');
    console.log(chalk.gray(`Check on it later at ${MY_SKILLS_URL}`));
    return;
  }

  const { lines, ok } = describeResult(submission);
  if (ok) spinner.succeed(chalk.green('Audit finished.'));
  else spinner.fail(chalk.red('Audit finished with problems.'));
  for (const line of lines) {
    if (line.kind === 'ok') console.log(chalk.green(line.text));
    else if (line.kind === 'wait') console.log(chalk.yellow(line.text));
    else if (line.kind === 'bad') console.log(chalk.red(line.text));
    else console.log(line.text);
  }
  console.log(chalk.gray(`\nDetails and review status: ${MY_SKILLS_URL}`));

  if (!ok) {
    throw new CLIError('The skill was not accepted.', 'ERR_AUDIT_FAILED', 1);
  }
}
