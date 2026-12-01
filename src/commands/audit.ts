import chalk from 'chalk';
import Table from 'cli-table3';
import { getRoots } from '../core/agent-targets.js';
import { revocationListFails } from '../core/revocations.js';
import { displayPath, runAudit, type AuditReport, type SkillReport } from '../core/audit-scan.js';
import type { Roots } from '../core/agents.js';

export interface AuditCommandOptions {
  json?: boolean;
  /** Commander sets this to false for `--no-fail`. */
  fail?: boolean;
  offline?: boolean;
  /** Test hooks. */
  roots?: Roots;
}

function agentsCell(agents: string[]): string {
  if (agents.length <= 3) return agents.join(', ');
  return `${agents.slice(0, 3).join(', ')} +${agents.length - 3}`;
}

function statusCell(skill: SkillReport): string {
  if (skill.status === 'clean') {
    if (skill.integrity === 'verified') return chalk.green('clean (matches lock)');
    return chalk.green('clean');
  }
  const kinds: string[] = [];
  if (skill.issues.some((i) => i.kind === 'revoked')) kinds.push('REVOKED');
  if (skill.issues.some((i) => i.kind === 'changed')) kinds.push('CHANGED');
  if (skill.issues.some((i) => i.kind === 'ioc')) kinds.push('BAD FILES');
  return chalk.red(kinds.join(' + '));
}

function trackedCell(skill: SkillReport): string {
  if (!skill.tracked) return chalk.dim('no');
  return skill.integrity === 'unknown' ? 'yes (no hash)' : 'yes';
}

function severityColor(severity: string, text: string): string {
  if (severity === 'critical' || severity === 'high') return chalk.red(text);
  if (severity === 'medium') return chalk.yellow(text);
  return text;
}

/** Commands that fix an issue, one per line. */
function fixes(skill: SkillReport, roots: Roots): string[] {
  const out: string[] = [];
  const globalFlag = skill.scope === 'global' ? ' --global' : '';
  const revoked = skill.issues.some((i) => i.kind === 'revoked');
  const changed = skill.issues.some((i) => i.kind === 'changed');
  if (revoked) {
    out.push(
      skill.tracked
        ? `ayc remove ${skill.name}${globalFlag}`
        : `Delete the folder: ${displayPath(skill.path, roots)}`,
    );
  } else if (changed && skill.tracked) {
    out.push(`ayc restore ${skill.name}${globalFlag}`);
  }
  if (skill.issues.some((i) => i.kind === 'ioc') && !revoked) {
    out.push(
      skill.tracked
        ? `If you did not add these files yourself: ayc remove ${skill.name}${globalFlag}`
        : `If you did not add these files yourself, delete the folder: ${displayPath(skill.path, roots)}`,
    );
  }
  return out;
}

export function renderAudit(report: AuditReport, roots: Roots): string {
  const lines: string[] = [];
  const { summary } = report;

  if (report.skills.length === 0) {
    lines.push(chalk.yellow('No installed skills found.'));
    lines.push(chalk.dim(`Looked in ${summary.foldersScanned} skills folder(s) for ${summary.agentsDetected.length} detected agent(s) and ~/.claude/plugins.`));
  } else {
    const table = new Table({
      head: [chalk.cyan('Skill and path'), chalk.cyan('Agents'), chalk.cyan('Scope'), chalk.cyan('In lock'), chalk.cyan('Status')],
      colWidths: [46, 22, 9, 17, 24],
      wordWrap: true,
      wrapOnWordBoundary: false,
    });
    for (const skill of report.skills) {
      table.push([
        `${chalk.bold(skill.name)}\n${chalk.dim(displayPath(skill.path, roots))}`,
        agentsCell(skill.agents),
        skill.scope,
        trackedCell(skill),
        statusCell(skill),
      ]);
    }
    lines.push(table.toString());
  }

  const flagged = report.skills.filter((s) => s.status === 'flagged');
  if (flagged.length > 0) {
    lines.push('');
    lines.push(chalk.red.bold(`Flagged (${flagged.length}):`));
    for (const skill of flagged) {
      lines.push('');
      lines.push(`${chalk.bold(skill.name)}  ${chalk.dim(displayPath(skill.path, roots))}`);
      for (const issue of skill.issues) {
        const where = issue.file ? ` ${chalk.dim(issue.file)}` : '';
        lines.push(`  ${severityColor(issue.severity, `[${issue.severity}] ${issue.id}`)}${where}`);
        lines.push(`    ${issue.message}`);
      }
      for (const fix of fixes(skill, roots)) lines.push(`  ${chalk.green('->')} ${fix}`);
    }
  }

  if (report.warnings.length > 0) {
    lines.push('');
    for (const warning of report.warnings) lines.push(chalk.yellow(`warning: ${warning}`));
  }

  lines.push('');
  const checked = `${summary.skills} skill(s), ${summary.tracked} in lockfile, ${summary.untracked} not in lockfile`;
  if (summary.flagged === 0) {
    lines.push(chalk.green(`All clear. ${checked}.`));
  } else {
    lines.push(chalk.red(`${summary.flagged} of ${summary.skills} skill(s) flagged.`) + ` ${checked}.`);
  }
  lines.push(chalk.dim('Files were read on this machine only. The only requests made were for the public revocation and rule lists.'));
  return lines.join('\n');
}

/**
 * `ayc audit`: check every installed skill, in every agent, for known-bad
 * files, edits since install, and revocations. Exit code 1 when anything is flagged.
 */
export async function auditCommand(options: AuditCommandOptions = {}): Promise<void> {
  const roots = options.roots ?? getRoots();
  const report = await runAudit({ roots, offline: options.offline });

  if (options.json) {
    console.log(JSON.stringify({ clean: report.summary.flagged === 0, ...report }, null, 2));
  } else {
    console.log(renderAudit(report, roots));
  }

  // A revocation list that does not verify, or lost its signature where keys exist, cannot clear anything, so it fails the run too.
  const untrusted = revocationListFails(report.remote.revocationSignature);
  if ((report.summary.flagged > 0 || untrusted) && options.fail !== false) {
    process.exitCode = 1;
  }
}
