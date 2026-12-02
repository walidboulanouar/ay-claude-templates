import chalk from 'chalk';
import { AGENTS, agentSkillsDir, defaultRoots, type AgentDef } from '../core/agents.js';
import { detectAgents } from '../core/detect-agents.js';

function row(agent: AgentDef, roots = defaultRoots()) {
  return {
    id: agent.id,
    name: agent.name,
    project: agent.projectDir,
    global: agent.globalDir,
    projectPath: agentSkillsDir(agent, 'local', roots),
    globalPath: agentSkillsDir(agent, 'global', roots),
  };
}

/**
 * `ayc agents`: list the agents found on this machine and where their skills
 * live. `--all` lists every supported agent instead.
 */
export async function agentsCommand(options: { all?: boolean; json?: boolean; home?: string }): Promise<void> {
  const list = options.all ? [...AGENTS] : detectAgents({ home: options.home });
  const roots = defaultRoots();
  if (options.home) roots.home = options.home;
  const rows = list.map((a) => row(a, roots));

  if (options.json) {
    console.log(JSON.stringify(rows, null, 2));
    return;
  }

  if (rows.length === 0) {
    console.log(chalk.yellow('No supported agents detected in your home folder.'));
    console.log(chalk.dim('Claude Code is used by default. See every supported id with: ayc agents --all'));
    return;
  }

  console.log(chalk.blue(options.all ? `All supported agents (${rows.length}):` : `Detected agents (${rows.length}):`));
  for (const r of rows) {
    console.log(`  ${chalk.green(r.id.padEnd(16))} ${r.name}`);
    console.log(chalk.dim(`      project: ${r.project}`));
    console.log(chalk.dim(`      global:  ${r.global ?? 'project-only'}`));
  }
  console.log(chalk.dim('\nInstall to one or more: ayc add owner/repo@skill --agent cursor codex'));
}
