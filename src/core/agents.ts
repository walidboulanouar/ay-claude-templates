import { homedir } from 'os';
import { join, resolve } from 'path';

/**
 * Agent registry. One table of every coding agent that skills.sh can install
 * to, keyed by the same `--agent` ids so commands carry over.
 *
 * Source: https://github.com/vercel-labs/skills/blob/main/docs/agents.md
 * Paths are kept in the same notation as that doc: `projectDir` is relative to
 * the project root, `globalDir` starts with `~/` (null = project-only agent).
 */
export interface AgentDef {
  /** The `--agent` id. Same ids as skills.sh. */
  id: string;
  /** Display name. */
  name: string;
  /** Skills folder inside a project, e.g. `.claude/skills/`. */
  projectDir: string;
  /** Skills folder in the user's home, e.g. `~/.claude/skills/`. Null when project-only. */
  globalDir: string | null;
}

/** Id of the default target, and the only one used when no flag is given in a script. */
export const DEFAULT_AGENT_ID = 'claude-code';

/** Shared project folder that many agents read. Our canonical copy lives here. */
export const CANONICAL_PROJECT_DIR = '.agents/skills/';
/** Canonical copy for global installs. */
export const CANONICAL_GLOBAL_DIR = '~/.agents/skills/';

type Row = [names: string[], ids: string[], projectDir: string, globalDir: string | null];

// One row per line of the skills.sh table. Rows that list several agents share
// the same folders; names and ids are listed in the same order.
const ROWS: Row[] = [
  [['AiderDesk'], ['aider-desk'], '.aider-desk/skills/', '~/.aider-desk/skills/'],
  [['Amp', 'Replit', 'Universal'], ['amp', 'replit', 'universal'], '.agents/skills/', '~/.config/agents/skills/'],
  [['Antigravity', 'Antigravity CLI'], ['antigravity', 'antigravity-cli'], '.agents/skills/', '~/.gemini/config/skills/'],
  [['AstrBot'], ['astrbot'], 'data/skills/', '~/.astrbot/data/skills/'],
  [['Autohand Code CLI'], ['autohand-code'], '.autohand/skills/', '~/.autohand/skills/'],
  [['Augment'], ['augment'], '.augment/skills/', '~/.augment/skills/'],
  [['IBM Bob'], ['bob'], '.bob/skills/', '~/.bob/skills/'],
  [['Claude Code'], ['claude-code'], '.claude/skills/', '~/.claude/skills/'],
  [['OpenClaw'], ['openclaw'], 'skills/', '~/.openclaw/skills/'],
  [
    ['Cline', 'Codex', 'Dexto', 'fx', 'Kimi Code CLI', 'Loaf', 'Pi', 'Sarvam Code', 'Warp', 'Zed'],
    ['cline', 'codex', 'dexto', 'fx', 'kimi-code-cli', 'loaf', 'pi', 'sarvam-code', 'warp', 'zed'],
    '.agents/skills/',
    '~/.agents/skills/',
  ],
  [['CodeArts Agent'], ['codearts-agent'], '.codeartsdoer/skills/', '~/.codeartsdoer/skills/'],
  [['CodeBuddy'], ['codebuddy'], '.codebuddy/skills/', '~/.codebuddy/skills/'],
  [['Codemaker'], ['codemaker'], '.codemaker/skills/', '~/.codemaker/skills/'],
  [['Code Studio'], ['codestudio'], '.codestudio/skills/', '~/.codestudio/skills/'],
  [['Command Code'], ['command-code'], '.commandcode/skills/', '~/.commandcode/skills/'],
  [['Continue'], ['continue'], '.continue/skills/', '~/.continue/skills/'],
  [['Cortex Code'], ['cortex'], '.cortex/skills/', '~/.snowflake/cortex/skills/'],
  [['Crush'], ['crush'], '.crush/skills/', '~/.config/crush/skills/'],
  [['Cursor'], ['cursor'], '.agents/skills/', '~/.cursor/skills/'],
  [['Deep Agents'], ['deepagents'], '.agents/skills/', '~/.deepagents/agent/skills/'],
  [['Devin for Terminal'], ['devin'], '.devin/skills/', '~/.config/devin/skills/'],
  [['Droid'], ['droid'], '.agents/skills/', '~/.factory/skills/'],
  [['Eve'], ['eve'], 'agent/skills/', null],
  [['Firebender'], ['firebender'], '.agents/skills/', '~/.firebender/skills/'],
  [['ForgeCode'], ['forgecode'], '.forge/skills/', '~/.forge/skills/'],
  [['Gemini CLI'], ['gemini-cli'], '.agents/skills/', '~/.gemini/skills/'],
  [['GitHub Copilot'], ['github-copilot'], '.agents/skills/', '~/.copilot/skills/'],
  [['Goose'], ['goose'], '.goose/skills/', '~/.config/goose/skills/'],
  [['Grok Build'], ['grok'], '.grok/skills/', '~/.grok/skills/'],
  [['Hermes Agent'], ['hermes-agent'], '.hermes/skills/', '~/.hermes/skills/'],
  [['inference.sh'], ['inference-sh'], '.inferencesh/skills/', '~/.inferencesh/skills/'],
  [['Jazz'], ['jazz'], '.jazz/skills/', '~/.jazz/skills/'],
  [['Junie'], ['junie'], '.junie/skills/', '~/.junie/skills/'],
  [['iFlow CLI'], ['iflow-cli'], '.iflow/skills/', '~/.iflow/skills/'],
  [['Kilo Code'], ['kilo'], '.agents/skills/', '~/.kilo/skills/'],
  [['Kimchi'], ['kimchi'], '.kimchi/skills/', '~/.config/kimchi/harness/skills/'],
  [['Kiro CLI'], ['kiro-cli'], '.kiro/skills/', '~/.kiro/skills/'],
  [['Kode'], ['kode'], '.kode/skills/', '~/.kode/skills/'],
  [['Lingma'], ['lingma'], '.lingma/skills/', '~/.lingma/skills/'],
  [['MCPJam'], ['mcpjam'], '.mcpjam/skills/', '~/.mcpjam/skills/'],
  [['MiniMax Code'], ['minimax-code'], '.minimax/skills/', '~/.minimax/skills/'],
  [['Mistral Vibe'], ['mistral-vibe'], '.vibe/skills/', '~/.vibe/skills/'],
  [['Moxby'], ['moxby'], '.moxby/skills/', '~/.moxby/skills/'],
  [['Mux'], ['mux'], '.mux/skills/', '~/.mux/skills/'],
  [['OpenCode'], ['opencode'], '.agents/skills/', '~/.config/opencode/skills/'],
  [['OpenHands'], ['openhands'], '.openhands/skills/', '~/.openhands/skills/'],
  [['Ona'], ['ona'], '.ona/skills/', '~/.ona/skills/'],
  [['Posit Assistant'], ['posit-assistant'], '.posit/assistant/skills/', '~/.posit/assistant/skills/'],
  [['Qoder'], ['qoder'], '.qoder/skills/', '~/.qoder/skills/'],
  [['Qoder CN'], ['qoder-cn'], '.qoder/skills/', '~/.qoder-cn/skills/'],
  [['Qwen Code'], ['qwen-code'], '.qwen/skills/', '~/.qwen/skills/'],
  [['Reasonix'], ['reasonix'], '.reasonix/skills/', '~/.reasonix/skills/'],
  [['Rovo Dev'], ['rovodev'], '.rovodev/skills/', '~/.rovodev/skills/'],
  [['Roo Code'], ['roo'], '.roo/skills/', '~/.roo/skills/'],
  [['Tabnine CLI'], ['tabnine-cli'], '.tabnine/agent/skills/', '~/.tabnine/agent/skills/'],
  [['Terramind'], ['terramind'], '.terramind/skills/', '~/.terramind/skills/'],
  [['Tinycloud'], ['tinycloud'], '.tinycloud/skills/', '~/.tinycloud/skills/'],
  [['Trae'], ['trae'], '.trae/skills/', '~/.trae/skills/'],
  [['Trae CN'], ['trae-cn'], '.trae/skills/', '~/.trae-cn/skills/'],
  [['Windsurf'], ['windsurf'], '.windsurf/skills/', '~/.codeium/windsurf/skills/'],
  [['ZCode'], ['zcode'], '.zcode/skills/', '~/.zcode/skills/'],
  [['Zencoder', 'Zenflow'], ['zencoder', 'zenflow'], '.zencoder/skills/', '~/.zencoder/skills/'],
  [['Neovate'], ['neovate'], '.neovate/skills/', '~/.neovate/skills/'],
  [['Pochi'], ['pochi'], '.pochi/skills/', '~/.pochi/skills/'],
  [['PromptScript'], ['promptscript'], '.agents/skills/', null],
  [['AdaL'], ['adal'], '.adal/skills/', '~/.adal/skills/'],
];

export const AGENTS: readonly AgentDef[] = ROWS.flatMap(([names, ids, projectDir, globalDir]) =>
  ids.map((id, i) => ({ id, name: names[i], projectDir, globalDir })),
);

const BY_ID = new Map<string, AgentDef>(AGENTS.map((a) => [a.id, a]));

export function getAgent(id: string): AgentDef | undefined {
  return BY_ID.get(id.trim().toLowerCase());
}

export function allAgentIds(): string[] {
  return AGENTS.map((a) => a.id);
}

export interface Roots {
  /** Project root, for project-scope folders. */
  projectRoot: string;
  /** Home folder, for `~/` folders. */
  home: string;
}

export function defaultRoots(): Roots {
  return { projectRoot: process.cwd(), home: homedir() };
}

/** Resolve a doc-style folder (`.claude/skills/` or `~/.claude/skills/`) to an absolute path. */
export function resolveAgentDir(dir: string, roots: Roots): string {
  if (dir.startsWith('~/')) return resolve(join(roots.home, dir.slice(2)));
  return resolve(roots.projectRoot, dir);
}

/**
 * Absolute skills folder of an agent for a scope, or null when the agent has
 * no folder for that scope (project-only agents have no global folder).
 */
export function agentSkillsDir(agent: AgentDef, scope: 'local' | 'global', roots: Roots): string | null {
  if (scope === 'local') return resolveAgentDir(agent.projectDir, roots);
  return agent.globalDir ? resolveAgentDir(agent.globalDir, roots) : null;
}

/** Folder that holds the single real copy of a skill when several agents are targeted. */
export function canonicalSkillsDir(scope: 'local' | 'global', roots: Roots): string {
  return resolveAgentDir(scope === 'local' ? CANONICAL_PROJECT_DIR : CANONICAL_GLOBAL_DIR, roots);
}
