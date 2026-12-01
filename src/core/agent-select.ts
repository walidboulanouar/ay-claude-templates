import inquirer from 'inquirer';
import { CLIError } from '../utils/errors.js';
import { AGENTS, DEFAULT_AGENT_ID, getAgent, type AgentDef } from './agents.js';
import { detectAgents } from './detect-agents.js';

export interface AgentSelectionInput {
  /** Values of `-a/--agent`, repeatable. Commas are accepted too. `*` means every agent. */
  agent?: string[];
  allAgents?: boolean;
  /** Never ask, even in a terminal. */
  noPrompt?: boolean;
}

export interface AgentSelectionDeps {
  /** Home folder used for detection. */
  home?: string;
  /** Override terminal detection. Tests use this. */
  interactive?: boolean;
  /** Override the prompt. Receives the choices, returns the chosen ids. */
  prompt?: (choices: AgentDef[]) => Promise<string[]>;
}

/** A terminal that can answer a question: not CI, stdin and stdout are TTYs. */
export function canPrompt(): boolean {
  const ci = process.env.CI;
  if (ci !== undefined && ci !== '' && ci !== 'false' && ci !== '0') return false;
  if (process.env.AYC_NO_PROMPT) return false;
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

function claude(): AgentDef {
  return getAgent(DEFAULT_AGENT_ID)!;
}

export function parseAgentIds(values: string[]): AgentDef[] {
  const ids = values
    .flatMap((v) => v.split(','))
    .map((v) => v.trim())
    .filter(Boolean);

  if (ids.includes('*')) return [...AGENTS];

  const unknown = ids.filter((id) => !getAgent(id));
  if (unknown.length > 0) {
    throw new CLIError(
      `Unknown agent id: ${unknown.join(', ')}`,
      'ERR_USAGE',
      1,
      'List valid ids with: ayc agents --all\n' +
        'Put the skill reference before -a, for example: ayc add owner/repo@skill -a cursor codex',
    );
  }

  const seen = new Set<string>();
  const out: AgentDef[] = [];
  for (const id of ids) {
    const agent = getAgent(id)!;
    if (!seen.has(agent.id)) {
      seen.add(agent.id);
      out.push(agent);
    }
  }
  return out;
}

async function defaultPrompt(choices: AgentDef[]): Promise<string[]> {
  const { picked } = await inquirer.prompt([
    {
      type: 'checkbox',
      name: 'picked',
      message: 'Install to which agents?',
      choices: choices.map((a) => ({
        name: `${a.name} (${a.id})`,
        value: a.id,
        checked: a.id === DEFAULT_AGENT_ID,
      })),
    },
  ]);
  return picked as string[];
}

/**
 * Decide which agents to install for.
 *
 * 1. `--all-agents` or `-a '*'`: every agent.
 * 2. `--agent <id...>`: exactly those.
 * 3. No flag, interactive terminal, other agents detected: ask (Claude Code is the default).
 * 4. No flag otherwise: Claude Code only. Scripts and CI behave as before.
 */
export async function resolveAgents(
  input: AgentSelectionInput,
  deps: AgentSelectionDeps = {},
): Promise<AgentDef[]> {
  if (input.allAgents) return [...AGENTS];
  if (input.agent && input.agent.length > 0) return parseAgentIds(input.agent);

  const interactive = deps.interactive ?? canPrompt();
  if (input.noPrompt || !interactive) return [claude()];

  const detected = detectAgents({ home: deps.home });
  const others = detected.filter((a) => a.id !== DEFAULT_AGENT_ID);
  if (others.length === 0) return [claude()];

  const choices = [claude(), ...others];
  const picked = await (deps.prompt ?? defaultPrompt)(choices);
  if (picked.length === 0) return [claude()];
  return parseAgentIds(picked);
}
