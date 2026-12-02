import { createHash } from 'crypto';
import { lstatSync, realpathSync } from 'fs';
import { cp, lstat, mkdir, readdir, readFile, readlink, rm, symlink } from 'fs/promises';
import { dirname, join, relative, resolve, sep } from 'path';
import { getClaudePaths } from '../utils/paths.js';
import { CLIError } from '../utils/errors.js';
import {
  agentSkillsDir,
  canonicalSkillsDir,
  DEFAULT_AGENT_ID,
  type AgentDef,
  type Roots,
} from './agents.js';
import { beginTransaction, movePath, nextBackupPath, pruneBackups } from './transaction.js';

export const INSTALL_MANIFEST = '.claude-install.json';

export type InstallScope = 'local' | 'global';

/**
 * Project root and home folder, derived from the Claude Code paths so that
 * anything that redirects those paths (tests, custom setups) moves every
 * agent folder with it. `.claude` always sits directly under both.
 */
export function getRoots(): Roots {
  const paths = getClaudePaths();
  return { projectRoot: dirname(paths.local), home: dirname(paths.global) };
}

// ---------------------------------------------------------------------------
// Hashing
// ---------------------------------------------------------------------------

function sha256Bytes(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function treeDigest(entries: Array<[path: string, digest: string]>): string {
  const h = createHash('sha256');
  for (const [path, digest] of [...entries].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
    h.update(`${path}\0${digest}\n`);
  }
  return h.digest('hex');
}

/** Tree hash of snapshot files. Same value as `hashDir` for a folder holding exactly these files. */
export function hashFiles(files: Array<{ path: string; contents: string }>): string {
  return treeDigest(files.map((f) => [f.path.replace(/\\/g, '/'), sha256Bytes(Buffer.from(f.contents, 'utf-8'))]));
}

async function walk(dir: string, prefix: string, out: Array<[string, string]>, skipTop: ReadonlySet<string>): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = join(dir, entry.name);
    if (!prefix && skipTop.has(entry.name)) continue;
    if (entry.isDirectory()) {
      await walk(full, rel, out, skipTop);
    } else if (entry.isFile()) {
      if (!prefix && entry.name === INSTALL_MANIFEST) continue;
      out.push([rel, sha256Bytes(await readFile(full))]);
    } else {
      // A symlink or special file inside a skill never comes from a snapshot.
      out.push([rel, `unexpected-${entry.isSymbolicLink() ? 'symlink' : 'entry'}`]);
    }
  }
}

/**
 * Tree hash of a folder on disk, ignoring the install manifest at its root.
 * `skipTopLevel` names top-level entries to leave out (used by `ayc audit` to
 * ignore dependencies installed after the snapshot was written).
 */
export async function hashDir(dir: string, skipTopLevel: readonly string[] = []): Promise<string> {
  const out: Array<[string, string]> = [];
  await walk(dir, '', out, new Set(skipTopLevel));
  return treeDigest(out);
}

async function assertHash(dir: string, expected: string, label: string): Promise<void> {
  let actual: string;
  try {
    actual = await hashDir(dir);
  } catch (error) {
    throw new CLIError(
      `Could not verify ${label}: ${error instanceof Error ? error.message : String(error)}`,
      'ERR_INTEGRITY',
    );
  }
  if (actual !== expected) {
    throw new CLIError(
      `Written files do not match the verified snapshot (${label}).`,
      'ERR_INTEGRITY',
      1,
      `Expected ${expected}\nComputed ${actual}\nNothing was kept.`,
    );
  }
}

// ---------------------------------------------------------------------------
// Planning
// ---------------------------------------------------------------------------

export interface TargetDir {
  /** Skills folder, absolute (the skill lives in `<skillsDir>/<name>`). */
  skillsDir: string;
  /** Agent ids that read this folder. */
  agents: string[];
}

export interface InstallPlan {
  /** Folder that holds the one real copy. */
  primary: TargetDir;
  /** Other folders, each gets a symlink (or a copy) of the primary. */
  links: TargetDir[];
  /** Agents with no folder for this scope (project-only agents in a global install). */
  skipped: string[];
  /** Every selected agent id. */
  agentIds: string[];
}

/**
 * Decide where a skill is stored.
 *
 * - Claude Code alone: the real copy goes to `claudeSkillsDir`, as before.
 * - Anything else: the real copy goes to the canonical folder
 *   (`.agents/skills` or `~/.agents/skills`) and every other folder links to it.
 */
export function planTargets(
  selected: AgentDef[],
  scope: InstallScope,
  roots: Roots,
  claudeSkillsDir: string,
): InstallPlan {
  const dirs = new Map<string, string[]>();
  const skipped: string[] = [];

  for (const agent of selected) {
    const dir = agent.id === DEFAULT_AGENT_ID ? resolve(claudeSkillsDir) : agentSkillsDir(agent, scope, roots);
    if (!dir) {
      skipped.push(agent.id);
      continue;
    }
    const ids = dirs.get(dir) ?? [];
    ids.push(agent.id);
    dirs.set(dir, ids);
  }

  if (dirs.size === 0) {
    throw new CLIError(
      'None of the selected agents has a skills folder for this scope.',
      'ERR_USAGE',
      1,
      'Project-only agents cannot be used with --global. Run: ayc agents --all',
    );
  }

  const agentIds = selected.map((a) => a.id);
  const claudeDir = resolve(claudeSkillsDir);
  if (dirs.size === 1 && dirs.has(claudeDir)) {
    return { primary: { skillsDir: claudeDir, agents: dirs.get(claudeDir)! }, links: [], skipped, agentIds };
  }

  const canonical = canonicalSkillsDir(scope, roots);
  const primary: TargetDir = { skillsDir: canonical, agents: dirs.get(canonical) ?? [] };
  const links: TargetDir[] = [];
  for (const [skillsDir, agents] of dirs) {
    if (skillsDir !== canonical) links.push({ skillsDir, agents });
  }
  return { primary, links, skipped, agentIds };
}

// ---------------------------------------------------------------------------
// Placing links
// ---------------------------------------------------------------------------

export type PlaceMethod = 'primary' | 'symlink' | 'copy';

export interface InstalledTarget {
  /** Absolute path of the skill folder (or link). */
  path: string;
  agents: string[];
  method: PlaceMethod;
}

interface PlacedLink extends InstalledTarget {
  skillsDir: string;
  /** Previous real folder moved aside, restored on rollback. */
  backup: string | null;
  /** Previous symlink target, restored on rollback. */
  previousLink: string | null;
}

async function pathExists(path: string): Promise<{ exists: boolean; isLink: boolean }> {
  try {
    const st = await lstat(path);
    return { exists: true, isLink: st.isSymbolicLink() };
  } catch {
    return { exists: false, isLink: false };
  }
}

/** True when `dest` is a symlink we may replace: it points into the canonical folder. */
export function isOwnLink(dest: string, scope: InstallScope, roots: Roots): boolean {
  try {
    if (!lstatSync(dest).isSymbolicLink()) return false;
    const target = realpathSync(dest);
    const canonical = safeReal(canonicalSkillsDir(scope, roots));
    return target === canonical || target.startsWith(canonical + sep);
  } catch {
    return false;
  }
}

function safeReal(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

async function placeLink(primaryPath: string, skillsDir: string, name: string, agents: string[]): Promise<PlacedLink> {
  await mkdir(skillsDir, { recursive: true });
  const dest = join(skillsDir, name);

  let backup: string | null = null;
  let previousLink: string | null = null;
  const state = await pathExists(dest);
  if (state.exists) {
    if (state.isLink) {
      previousLink = await readlink(dest);
      await rm(dest, { force: true });
    } else {
      backup = nextBackupPath(skillsDir, name);
      await movePath(dest, backup);
    }
  }

  let method: PlaceMethod = 'symlink';
  try {
    if (process.platform === 'win32') throw new Error('symlinks are not used on Windows');
    await symlink(relative(skillsDir, primaryPath), dest, 'dir');
  } catch {
    // Symlinks can fail (no permission, unsupported filesystem). Copy instead.
    method = 'copy';
    try {
      await cp(primaryPath, dest, { recursive: true });
    } catch (error) {
      await rm(dest, { recursive: true, force: true }).catch(() => {});
      await restoreLink({ path: dest, agents, method, skillsDir, backup, previousLink });
      throw error;
    }
  }
  return { path: dest, agents, method, skillsDir, backup, previousLink };
}

async function restoreLink(link: PlacedLink): Promise<void> {
  await rm(link.path, { recursive: true, force: true }).catch(() => {});
  if (link.backup) {
    await movePath(link.backup, link.path).catch(() => {});
  } else if (link.previousLink) {
    await symlink(link.previousLink, link.path, 'dir').catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Install and remove
// ---------------------------------------------------------------------------

export interface WriteOptions {
  name: string;
  plan: InstallPlan;
  /** Write every file (and the install manifest) into the staging folder. */
  populate: (stageDir: string) => Promise<void>;
  /** Tree hash the staged files must have. When omitted, the staged files define it. */
  expectedHash?: string;
}

export interface WriteResult {
  /** The real copy. */
  primaryPath: string;
  targets: InstalledTarget[];
  hash: string;
}

/**
 * Stage, verify, commit, link, verify again. If anything fails, every target is
 * put back the way it was (previous versions restored, new links removed).
 */
export async function writeSkillToTargets(options: WriteOptions): Promise<WriteResult> {
  const { name, plan, populate } = options;
  const primarySkillsDir = plan.primary.skillsDir;
  const primaryPath = join(primarySkillsDir, name);

  await mkdir(primarySkillsDir, { recursive: true });
  const tx = await beginTransaction(primarySkillsDir, name);

  let backupDir: string | null = null;
  let committed = false;
  const placed: PlacedLink[] = [];

  try {
    await populate(tx.stageDir);
    const hash = options.expectedHash ?? (await hashDir(tx.stageDir));
    await assertHash(tx.stageDir, hash, `${name} before commit`);

    ({ backupDir } = await tx.commit());
    committed = true;
    await assertHash(primaryPath, hash, primaryPath);

    for (const link of plan.links) {
      const result = await placeLink(primaryPath, link.skillsDir, name, link.agents);
      placed.push(result);
      await assertHash(result.path, hash, result.path);
    }
    for (const result of placed) {
      await pruneBackups(result.skillsDir, name, 1);
    }

    const targets: InstalledTarget[] = [
      { path: primaryPath, agents: plan.primary.agents, method: 'primary' },
      ...placed.map(({ path, agents, method }) => ({ path, agents, method })),
    ];
    return { primaryPath, targets, hash };
  } catch (error) {
    for (const link of placed.reverse()) {
      await restoreLink(link);
    }
    if (committed) {
      await rm(primaryPath, { recursive: true, force: true }).catch(() => {});
      if (backupDir) await movePath(backupDir, primaryPath).catch(() => {});
    } else {
      await tx.abort();
    }
    throw error;
  }
}

/** Remove one skill folder or link. A symlink is unlinked, never followed. */
export async function removeTarget(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true });
}

/**
 * After the real copy changed (rollback), refresh targets that hold their own
 * copy. Symlinks follow the real copy by themselves.
 */
export async function refreshCopies(primaryPath: string, targets: InstalledTarget[]): Promise<void> {
  for (const target of targets) {
    if (target.method !== 'copy') continue;
    await rm(target.path, { recursive: true, force: true });
    await cp(primaryPath, target.path, { recursive: true });
  }
}
