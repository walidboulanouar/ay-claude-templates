import { existsSync } from 'fs';
import { homedir } from 'os';
import { dirname, join } from 'path';
import { AGENTS, type AgentDef } from './agents.js';

/**
 * Detection looks for each agent's global config folder in the home dir.
 *
 * For most agents that folder is the parent of the global skills folder
 * (`~/.cursor/skills/` -> `~/.cursor`). Some agents share one skills folder
 * (for example `~/.agents/skills/`), so the parent says nothing about which of
 * them is installed. Those use an explicit folder below, or are not detected
 * at all (they can still be chosen with `--agent`).
 */
const SHARED_FOLDER_CONFIG: Record<string, string | null> = {
  // Agents that read `~/.agents/skills/`
  cline: '.cline',
  codex: '.codex',
  dexto: '.dexto',
  fx: null,
  'kimi-code-cli': '.kimi',
  loaf: null,
  pi: '.pi',
  'sarvam-code': null,
  warp: '.warp',
  zed: '.config/zed',
  // Agents that read `~/.config/agents/skills/`
  amp: '.config/amp',
  replit: null,
  universal: null,
  // Agents that read `~/.gemini/config/skills/`
  antigravity: '.gemini/antigravity',
  'antigravity-cli': null,
};

/** Home-relative config folder used to detect an agent, or null if it cannot be detected. */
export function agentConfigDir(agent: AgentDef): string | null {
  if (!agent.globalDir) return null; // project-only agents have no home folder
  if (agent.id in SHARED_FOLDER_CONFIG) return SHARED_FOLDER_CONFIG[agent.id];
  const skillsDir = agent.globalDir.replace(/^~\//, '').replace(/\/+$/, '');
  return dirname(skillsDir).replace(/\\/g, '/');
}

export interface DetectOptions {
  /** Home folder to look in. Defaults to the real home dir. Tests pass a temp dir. */
  home?: string;
}

/** Agents whose config folder exists in the home dir, in table order. */
export function detectAgents(options: DetectOptions = {}): AgentDef[] {
  const home = options.home ?? homedir();
  return AGENTS.filter((agent) => {
    const rel = agentConfigDir(agent);
    return rel !== null && rel !== '.' && existsSync(join(home, rel));
  });
}
