import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { mkdir, mkdtemp, readFile, readdir, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { fileURLToPath } from 'url';
import {
  AGENTS,
  agentSkillsDir,
  canonicalSkillsDir,
  getAgent,
  resolveAgentDir,
  type Roots,
} from '../core/agents.js';
import { agentConfigDir, detectAgents } from '../core/detect-agents.js';
import { parseAgentIds, resolveAgents } from '../core/agent-select.js';
import { planTargets, hashDir, hashFiles } from '../core/agent-targets.js';
import { githubRepo, parseSkillsLock } from '../commands/import.js';

const roots: Roots = { projectRoot: '/work/proj', home: '/home/me' };

describe('agent registry', () => {
  it('has unique ids and covers every skills.sh row (79 ids)', () => {
    const ids = AGENTS.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThanOrEqual(79);
    for (const a of AGENTS) {
      expect(a.id).toMatch(/^[a-z0-9-]+$/);
      expect(a.name.length).toBeGreaterThan(0);
      expect(a.projectDir.endsWith('skills/')).toBe(true);
      if (a.globalDir) expect(a.globalDir.startsWith('~/')).toBe(true);
    }
  });

  it.each([
    ['claude-code', '.claude/skills/', '~/.claude/skills/'],
    ['cursor', '.agents/skills/', '~/.cursor/skills/'],
    ['windsurf', '.windsurf/skills/', '~/.codeium/windsurf/skills/'],
    ['codex', '.agents/skills/', '~/.agents/skills/'],
    ['amp', '.agents/skills/', '~/.config/agents/skills/'],
    ['opencode', '.agents/skills/', '~/.config/opencode/skills/'],
    ['openclaw', 'skills/', '~/.openclaw/skills/'],
    ['qoder-cn', '.qoder/skills/', '~/.qoder-cn/skills/'],
    ['zenflow', '.zencoder/skills/', '~/.zencoder/skills/'],
    ['eve', 'agent/skills/', null],
    ['promptscript', '.agents/skills/', null],
  ])('%s: project %s, global %s', (id, project, global) => {
    const agent = getAgent(id)!;
    expect(agent.projectDir).toBe(project);
    expect(agent.globalDir).toBe(global);
  });

  it('ids from grouped rows keep their own display names', () => {
    expect(getAgent('kimi-code-cli')?.name).toBe('Kimi Code CLI');
    expect(getAgent('antigravity-cli')?.name).toBe('Antigravity CLI');
    expect(getAgent('universal')?.name).toBe('Universal');
    expect(getAgent('CURSOR')?.id).toBe('cursor');
    expect(getAgent('nope')).toBeUndefined();
  });

  it('resolves project and home folders without a trailing slash', () => {
    expect(resolveAgentDir('.claude/skills/', roots)).toBe('/work/proj/.claude/skills');
    expect(resolveAgentDir('~/.claude/skills/', roots)).toBe('/home/me/.claude/skills');
    expect(agentSkillsDir(getAgent('windsurf')!, 'global', roots)).toBe('/home/me/.codeium/windsurf/skills');
    expect(agentSkillsDir(getAgent('eve')!, 'global', roots)).toBeNull();
    expect(agentSkillsDir(getAgent('eve')!, 'local', roots)).toBe('/work/proj/agent/skills');
    expect(canonicalSkillsDir('local', roots)).toBe('/work/proj/.agents/skills');
    expect(canonicalSkillsDir('global', roots)).toBe('/home/me/.agents/skills');
  });
});

describe('agent detection', () => {
  let home: string;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'ayc-detect-'));
  });
  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('finds nothing in an empty home', () => {
    expect(detectAgents({ home })).toEqual([]);
  });

  it('finds agents from their global config folders, in table order', async () => {
    await mkdir(join(home, '.cursor'), { recursive: true });
    await mkdir(join(home, '.claude'), { recursive: true });
    await mkdir(join(home, '.codeium/windsurf'), { recursive: true });
    await mkdir(join(home, '.config/opencode'), { recursive: true });
    expect(detectAgents({ home }).map((a) => a.id)).toEqual(['claude-code', 'cursor', 'opencode', 'windsurf']);
  });

  it('does not treat a shared skills folder as proof an agent is installed', async () => {
    await mkdir(join(home, '.agents/skills'), { recursive: true });
    expect(detectAgents({ home })).toEqual([]);
    await mkdir(join(home, '.codex'), { recursive: true });
    expect(detectAgents({ home }).map((a) => a.id)).toEqual(['codex']);
  });

  it('never detects project-only agents', () => {
    expect(agentConfigDir(getAgent('eve')!)).toBeNull();
    expect(agentConfigDir(getAgent('claude-code')!)).toBe('.claude');
    expect(agentConfigDir(getAgent('windsurf')!)).toBe('.codeium/windsurf');
  });
});

describe('agent selection', () => {
  it('parses repeated, comma separated and duplicate ids', () => {
    expect(parseAgentIds(['cursor', 'codex,cursor', ' windsurf ']).map((a) => a.id)).toEqual(['cursor', 'codex', 'windsurf']);
    expect(parseAgentIds(['*']).length).toBe(AGENTS.length);
  });

  it('rejects unknown ids with a hint', () => {
    expect(() => parseAgentIds(['cursor', 'nope'])).toThrowError(/Unknown agent id: nope/);
  });

  it('no flag and not interactive: Claude Code only', async () => {
    const picked = await resolveAgents({}, { interactive: false });
    expect(picked.map((a) => a.id)).toEqual(['claude-code']);
  });

  it('flags win and never prompt', async () => {
    const prompt = async () => {
      throw new Error('must not prompt');
    };
    expect((await resolveAgents({ agent: ['cursor'] }, { interactive: true, prompt })).map((a) => a.id)).toEqual(['cursor']);
    expect((await resolveAgents({ allAgents: true }, { interactive: true, prompt })).length).toBe(AGENTS.length);
  });

  describe('interactive', () => {
    let home: string;
    beforeEach(async () => {
      home = await mkdtemp(join(tmpdir(), 'ayc-select-'));
    });
    afterEach(async () => {
      await rm(home, { recursive: true, force: true });
    });

    it('asks which detected agents, with Claude Code first', async () => {
      await mkdir(join(home, '.cursor'), { recursive: true });
      await mkdir(join(home, '.kiro'), { recursive: true });
      let offered: string[] = [];
      const picked = await resolveAgents({}, {
        interactive: true,
        home,
        prompt: async (choices) => {
          offered = choices.map((c) => c.id);
          return ['claude-code', 'kiro-cli'];
        },
      });
      expect(offered).toEqual(['claude-code', 'cursor', 'kiro-cli']);
      expect(picked.map((a) => a.id)).toEqual(['claude-code', 'kiro-cli']);
    });

    it('does not ask when only Claude Code (or nothing) is detected', async () => {
      await mkdir(join(home, '.claude'), { recursive: true });
      const prompt = async () => {
        throw new Error('must not prompt');
      };
      expect((await resolveAgents({}, { interactive: true, home, prompt })).map((a) => a.id)).toEqual(['claude-code']);
    });

    it('an empty answer falls back to Claude Code; noPrompt skips the question', async () => {
      await mkdir(join(home, '.cursor'), { recursive: true });
      expect((await resolveAgents({}, { interactive: true, home, prompt: async () => [] })).map((a) => a.id)).toEqual(['claude-code']);
      const prompt = async () => {
        throw new Error('must not prompt');
      };
      expect((await resolveAgents({ noPrompt: true }, { interactive: true, home, prompt })).map((a) => a.id)).toEqual(['claude-code']);
    });
  });
});

describe('install planning', () => {
  const claudeDir = '/work/proj/.claude/skills';
  const pick = (...ids: string[]) => ids.map((id) => getAgent(id)!);

  it('Claude Code alone keeps its own folder and has no links', () => {
    const plan = planTargets(pick('claude-code'), 'local', roots, claudeDir);
    expect(plan.primary.skillsDir).toBe(claudeDir);
    expect(plan.links).toEqual([]);
  });

  it('anything else stores the real copy in the canonical folder', () => {
    const plan = planTargets(pick('claude-code', 'windsurf', 'cursor'), 'local', roots, claudeDir);
    expect(plan.primary).toEqual({ skillsDir: '/work/proj/.agents/skills', agents: ['cursor'] });
    expect(plan.links.map((l) => l.skillsDir)).toEqual([claudeDir, '/work/proj/.windsurf/skills']);
  });

  it('global scope uses ~/.agents/skills and skips project-only agents', () => {
    const plan = planTargets(pick('codex', 'eve', 'windsurf'), 'global', roots, '/home/me/.claude/skills');
    expect(plan.primary.skillsDir).toBe('/home/me/.agents/skills');
    expect(plan.links.map((l) => l.skillsDir)).toEqual(['/home/me/.codeium/windsurf/skills']);
    expect(plan.skipped).toEqual(['eve']);
  });
});

describe('tree hashing', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ayc-hash-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('hashDir equals hashFiles for the same files and ignores the install manifest', async () => {
    const { writeFile } = await import('fs/promises');
    await mkdir(join(dir, 'scripts'), { recursive: true });
    await writeFile(join(dir, 'SKILL.md'), '# hi');
    await writeFile(join(dir, 'scripts/run.sh'), 'echo');
    await writeFile(join(dir, '.claude-install.json'), '{}');
    const files = [
      { path: 'scripts/run.sh', contents: 'echo' },
      { path: 'SKILL.md', contents: '# hi' },
    ];
    expect(await hashDir(dir)).toBe(hashFiles(files));
    await writeFile(join(dir, 'SKILL.md'), '# changed');
    expect(await hashDir(dir)).not.toBe(hashFiles(files));
  });
});

describe('skills.sh lockfile parsing', () => {
  it('reads the version 2 object form and the array form', () => {
    const obj = parseSkillsLock(JSON.stringify({
      version: 2,
      skills: { a: { source: 'o/r', sourceType: 'github', computedHash: 'h', commit: 'c' } },
    }));
    expect(obj).toEqual([{ name: 'a', source: 'o/r', sourceType: 'github', computedHash: 'h', commit: 'c' }]);

    const arr = parseSkillsLock(JSON.stringify({ skills: [{ name: 'b', source: 'o/r' }] }));
    expect(arr[0]).toMatchObject({ name: 'b', source: 'o/r', commit: null });
  });

  it('maps GitHub sources only', () => {
    expect(githubRepo('o/r', 'github')).toEqual({ owner: 'o', repo: 'r' });
    expect(githubRepo('o/r', null)).toEqual({ owner: 'o', repo: 'r' });
    expect(githubRepo('https://github.com/o/r.git', null)).toEqual({ owner: 'o', repo: 'r' });
    expect(githubRepo('https://github.com/o/r/tree/main/x', null)).toEqual({ owner: 'o', repo: 'r' });
    expect(githubRepo('o/r', 'git')).toBeNull();
    expect(githubRepo('https://example.com/x.git', null)).toBeNull();
    expect(githubRepo(null, null)).toBeNull();
  });
});

describe('package and links', () => {
  const root = fileURLToPath(new URL('../..', import.meta.url));

  it('ships ay-claude, ayc and ayclaude as bins on the same entry', async () => {
    const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf-8'));
    expect(pkg.bin).toEqual({
      'ay-claude': './dist/index.js',
      ayc: './dist/index.js',
      ayclaude: './dist/index.js',
    });
  });

  it('has no links to the old domain left in src or the README (support email aside)', async () => {
    const files: string[] = [join(root, 'README.md'), join(root, 'package.json')];
    const walk = async (dir: string) => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else if (entry.name.endsWith('.ts')) files.push(full);
      }
    };
    await walk(join(root, 'src'));

    const offenders: string[] = [];
    for (const file of files) {
      const text = await readFile(file, 'utf-8');
      for (const line of text.split('\n')) {
        const stripped = line.replace(/support@ay-claude\.com/g, '');
        if (/ay-claude\.com/.test(stripped)) offenders.push(`${file}: ${line.trim()}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
