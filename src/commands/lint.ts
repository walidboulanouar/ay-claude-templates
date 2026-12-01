import chalk from 'chalk';
import { lintSkill, type LintReport } from '../core/lint.js';

export interface LintCommandOptions {
  json?: boolean;
}

export function renderLint(report: LintReport): string {
  const lines: string[] = [];
  lines.push(chalk.bold(`Lint ${report.dir}`));
  if (report.issues.length === 0) {
    lines.push(chalk.green('No problems found.'));
    return lines.join('\n');
  }
  for (const issue of report.issues) {
    const where = issue.file ? ` ${issue.file}${issue.line ? `:${issue.line}` : ''}` : '';
    const tag = issue.level === 'error' ? chalk.red('error  ') : chalk.yellow('warning');
    lines.push(`  ${tag} ${chalk.dim(issue.id)}${chalk.dim(where)}`);
    lines.push(`          ${issue.message}`);
  }
  lines.push('');
  const summary = `${report.errors} error(s), ${report.warnings} warning(s)`;
  lines.push(report.errors > 0 ? chalk.red(summary) : chalk.yellow(summary));
  return lines.join('\n');
}

/**
 * `ayc lint <path>`: offline checks of one skill (a SKILL.md or its folder).
 * Exit code 1 when there is an error. Nothing is sent anywhere.
 */
export async function lintCommand(path: string, options: LintCommandOptions = {}): Promise<void> {
  const report = await lintSkill(path);
  if (options.json) {
    console.log(JSON.stringify({ ok: report.errors === 0, ...report }, null, 2));
  } else {
    console.log(renderLint(report));
  }
  if (report.errors > 0) process.exitCode = 1;
}
