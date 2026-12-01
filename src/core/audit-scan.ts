import { existsSync } from 'fs';
import { readdir, readFile, realpath, stat } from 'fs/promises';
import { join, relative, resolve, sep } from 'path';
import { AGENTS, agentSkillsDir, type AgentDef, type Roots } from './agents.js';
import { hashDir } from './agent-targets.js';
import { detectAgents } from './detect-agents.js';
import { getAPIClient } from './api-client.js';
import {
  DEPENDENCY_DIRS,
  parseRemoteRules,
  scanSkillDir,
  type IocFinding,
  type RemoteIocRule,
  type Severity,
} from './ioc-rules.js';
import { lockPath, readLock, type LockEntry, type LockFile } from './lockfile.js';
import { fetchRemoteList } from './remote-cache.js';
import { fetchRevocations, matchRevocation, revocationListFails, verifyRevocationList, type RevocationList } from './revocations.js';
import { sanitizeName } from './snapshot.js';

export type SkillScope = 'project' | 'global' | 'plugin';
export type IssueKind = 'ioc' | 'changed' | 'revoked';
export type Integrity = 'verified' | 'changed' | 'unknown' | 'untracked';

export interface AuditIssue {
  kind: IssueKind;
  /** Rule id for IOC findings, `changed` or `revoked` otherwise. */
  id: string;
  severity: Severity;
  message: string;
  file?: string;
}

export interface SkillReport {
  name: string;
  /** Where the agent finds it (first path seen). */
  path: string;
  /** Every path that leads to this folder (symlinks and copies in other agent folders). */
  alsoAt: string[];
  scope: SkillScope;
  agents: string[];
  tracked: boolean;
  /** `owner/repo@slug` of the lockfile entry, when tracked. */
  lockKey: string | null;
  commit: string | null;
  integrity: Integrity;
  status: 'clean' | 'flagged';
  issues: AuditIssue[];
  filesScanned: number;
  truncated: boolean;
}

export interface AuditReport {
  skills: SkillReport[];
  warnings: string[];
  summary: {
    skills: number;
    flagged: number;
    tracked: number;
    untracked: number;
    agentsDetected: string[];
    foldersScanned: number;
  };
  remote: {
    revocations: 'network' | 'cache' | 'stale-cache' | 'none';
    /** Signature check of the revocation list. 'none' when there was no list to check. */
    revocationSignature: 'verified' | 'unsigned' | 'invalid' | 'none';
    revocationCount: number;
    iocRules: 'network' | 'cache' | 'stale-cache' | 'none';
    iocRuleCount: number;
  };
}

export interface AuditOptions {
  roots: Roots;
  /** Do not call the API. A saved copy of the lists is used when there is one. */
  offline?: boolean;
  now?: number;
}

/** Folders that are too generic to treat as skills folders unless the agent itself is detected. */
const GENERIC_PROJECT_DIRS = new Set(['skills/', 'data/skills/', 'agent/skills/']);
const TRANSIENT = /\.(bak|tmp)-/;
const PLUGIN_MAX_DEPTH = 8;
const PLUGIN_MAX_DIRS = 3000;

interface Candidate {
  dir: string;
  scope: SkillScope;
  agentIds: Set<string>;
}

function folderCandidates(roots: Roots, detected: AgentDef[]): Candidate[] {
  const detectedIds = new Set(detected.map((a) => a.id));
  const byDir = new Map<string, Candidate>();

  const add = (dir: string, scope: SkillScope, agent: AgentDef) => {
    const key = `${scope}:${dir}`;
    const entry = byDir.get(key) ?? { dir, scope, agentIds: new Set<string>() };
    entry.agentIds.add(agent.id);
    byDir.set(key, entry);
  };

  for (const agent of AGENTS) {
    const known = detectedIds.has(agent.id) || agent.id === 'claude-code';
    const local = agentSkillsDir(agent, 'local', roots);
    if (local && (known ? true : existsSync(local) && !GENERIC_PROJECT_DIRS.has(agent.projectDir))) {
      add(local, 'project', agent);
    }
    const global = agentSkillsDir(agent, 'global', roots);
    if (global && (known || existsSync(global))) add(global, 'global', agent);
  }

  return [...byDir.values()].filter((c) => existsSync(c.dir));
}

function agentsForDisplay(ids: Set<string>, detected: Set<string>): string[] {
  const all = [...ids];
  const known = all.filter((id) => detected.has(id) || id === 'claude-code');
  return known.length > 0 ? known : all;
}

async function isDir(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function childSkillDirs(dir: string): Promise<Array<{ name: string; path: string }>> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: Array<{ name: string; path: string }> = [];
  for (const entry of entries) {
    if (TRANSIENT.test(entry.name)) continue;
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const path = join(dir, entry.name);
    if (await isDir(path)) out.push({ name: entry.name, path });
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * Plugin folders have no fixed layout. A unit is the nearest folder that holds
 * a SKILL.md or a `.claude-plugin` folder; everything below it is scanned with it.
 */
async function pluginUnits(pluginsDir: string): Promise<Array<{ name: string; path: string }>> {
  const units: Array<{ name: string; path: string }> = [];
  let visited = 0;

  async function walk(dir: string, depth: number): Promise<void> {
    if (visited >= PLUGIN_MAX_DIRS) return;
    visited += 1;
    if (dir !== pluginsDir && (existsSync(join(dir, 'SKILL.md')) || existsSync(join(dir, '.claude-plugin')))) {
      units.push({ name: relative(pluginsDir, dir).split(sep).join('/'), path: dir });
      return;
    }
    if (depth >= PLUGIN_MAX_DEPTH) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (!entry.isDirectory()) continue; // symlinks are not followed inside plugins
      if (entry.name === '.git' || DEPENDENCY_DIRS.has(entry.name)) continue;
      await walk(join(dir, entry.name), depth + 1);
    }
  }

  await walk(pluginsDir, 0);
  return units;
}

interface Manifest {
  owner?: string;
  repo?: string;
  slug?: string;
  commit_sha?: string;
}

async function readManifest(dir: string): Promise<Manifest | null> {
  try {
    const raw = JSON.parse(await readFile(join(dir, '.claude-install.json'), 'utf-8')) as Record<string, unknown>;
    if (raw.source !== 'remote') return null;
    const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
    return { owner: str(raw.owner), repo: str(raw.repo), slug: str(raw.slug), commit_sha: str(raw.commit_sha) };
  } catch {
    return null;
  }
}

function findEntry(lock: LockFile | null, name: string, manifest: Manifest | null): LockEntry | null {
  if (!lock) return null;
  let matches = Object.values(lock.skills).filter((e) => sanitizeName(e.slug) === name);
  if (matches.length > 1 && manifest?.owner && manifest.repo) {
    const narrowed = matches.filter((e) => e.owner === manifest.owner && e.repo === manifest.repo);
    if (narrowed.length > 0) matches = narrowed;
  }
  return matches[0] ?? null;
}

async function safeReadLock(path: string, warnings: string[]): Promise<LockFile | null> {
  try {
    return await readLock(path);
  } catch (error) {
    warnings.push(`Could not read ${path}: ${error instanceof Error ? error.message : String(error)}. Skills were not matched against it.`);
    return null;
  }
}

async function checkIntegrity(realPath: string, entry: LockEntry): Promise<Integrity> {
  if (!entry.tree) return 'unknown';
  // Dependencies installed after the snapshot, and the lockfile npm writes, are not skill code.
  const skip = ['node_modules', '.deps'];
  if ((await hashDir(realPath, skip)) === entry.tree) return 'verified';
  if ((await hashDir(realPath, [...skip, 'package-lock.json'])) === entry.tree) return 'verified';
  return 'changed';
}

function toIssue(finding: IocFinding): AuditIssue {
  return {
    kind: 'ioc',
    id: finding.ruleId,
    severity: finding.severity,
    message: finding.detail ? `${finding.reason} (${finding.detail})` : finding.reason,
    file: finding.file,
  };
}

interface Found {
  name: string;
  real: string;
  paths: string[];
  scope: SkillScope;
  scopes: Set<SkillScope>;
  agentIds: Set<string>;
}

/**
 * Audit every installed skill in every agent folder, plus Claude Code plugins.
 *
 * Reads only local files. The only network calls fetch the public revocation
 * list and IOC rules, with no skill names or file contents in the requests.
 */
export async function runAudit(options: AuditOptions): Promise<AuditReport> {
  const { roots } = options;
  const warnings: string[] = [];
  const detected = detectAgents({ home: roots.home });
  const detectedIds = new Set(detected.map((a) => a.id));

  // 1. Find every skill folder, one entry per real folder on disk.
  const found = new Map<string, Found>();
  const candidates = folderCandidates(roots, detected);
  const addFound = async (name: string, path: string, scope: SkillScope, agentIds: Iterable<string>) => {
    let real: string;
    try {
      real = await realpath(path);
    } catch {
      return;
    }
    const entry = found.get(real) ?? { name, real, paths: [], scope, scopes: new Set<SkillScope>(), agentIds: new Set<string>() };
    entry.scopes.add(scope);
    if (!entry.paths.includes(path)) entry.paths.push(path);
    for (const id of agentIds) entry.agentIds.add(id);
    found.set(real, entry);
  };

  for (const candidate of candidates) {
    for (const child of await childSkillDirs(candidate.dir)) {
      await addFound(child.name, child.path, candidate.scope, candidate.agentIds);
    }
  }

  const pluginsDir = join(roots.home, '.claude', 'plugins');
  if (existsSync(pluginsDir)) {
    for (const unit of await pluginUnits(pluginsDir)) {
      await addFound(unit.name, unit.path, 'plugin', ['claude-code']);
    }
  }

  // 2. Lockfiles and remote lists.
  const [localLock, globalLock] = await Promise.all([
    safeReadLock(lockPath('local', roots), warnings),
    safeReadLock(lockPath('global', roots), warnings),
  ]);

  const [revocationResult, iocResult] = await Promise.all([
    fetchRevocations({ home: roots.home, offline: options.offline, now: options.now }),
    fetchRemoteList<RemoteIocRule[]>({
      name: 'ioc-rules',
      home: roots.home,
      label: 'extra file rule list',
      offline: options.offline,
      now: options.now,
      fetch: () => getAPIClient().getIocRules(),
      parse: parseRemoteRules,
    }),
  ]);
  // A missing endpoint is expected until the server ships it. Say so once, quietly.
  for (const result of [revocationResult, iocResult]) {
    if (result.warning) warnings.push(result.warning);
  }
  const revocations: RevocationList | null = revocationResult.data;
  if (revocations && revocations.dropped > 0) {
    warnings.push(`${revocations.dropped} entr${revocations.dropped === 1 ? 'y' : 'ies'} in the revocation list could not be read and were ignored.`);
  }
  let revocationSignature: AuditReport['remote']['revocationSignature'] = 'none';
  if (revocations) {
    revocationSignature = verifyRevocationList(revocations);
    if (revocationSignature === 'unsigned') {
      warnings.push(
        revocationListFails(revocationSignature)
          ? 'The revocation list has no signature. This build has keys to check it with, so a missing signature is treated as tampering, and the run fails.'
          : 'The revocation list is not signed, so it could not be verified. Treat a clean result with care.',
      );
    } else if (revocationSignature === 'invalid') {
      warnings.push('The signature of the revocation list does not verify. The list may have been tampered with, so a clean result cannot be trusted.');
    }
  }
  const remoteRules = iocResult.data ?? [];

  // 3. Check each skill.
  const skills: SkillReport[] = [];
  const ordered = [...found.values()].sort((a, b) => (a.paths[0] < b.paths[0] ? -1 : a.paths[0] > b.paths[0] ? 1 : 0));

  for (const item of ordered) {
    const issues: AuditIssue[] = [];
    const manifest = await readManifest(item.real);
    const locks = [item.scopes.has('project') ? localLock : null, item.scopes.has('global') ? globalLock : null];
    let entry: LockEntry | null = null;
    for (const lock of locks) entry = entry ?? findEntry(lock, item.name, manifest);

    let integrity: Integrity = 'untracked';
    if (entry) {
      try {
        integrity = await checkIntegrity(item.real, entry);
      } catch (error) {
        integrity = 'unknown';
        warnings.push(`Could not hash ${item.paths[0]}: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (integrity === 'changed') {
        issues.push({
          kind: 'changed',
          id: 'changed',
          severity: 'high',
          message: `Files differ from the audited snapshot that was installed. Reinstall the locked copy with: ayc restore ${item.name}`,
        });
      }
    }

    const identity = entry
      ? { owner: entry.owner, repo: entry.repo, slug: entry.slug, commit: entry.commit || null }
      : manifest?.owner && manifest.repo && manifest.slug
        ? { owner: manifest.owner, repo: manifest.repo, slug: manifest.slug, commit: manifest.commit_sha ?? null }
        : null;
    if (identity && revocations) {
      const hit = matchRevocation(revocations, identity);
      if (hit) {
        const why = hit.reason ? `: ${hit.reason}` : '';
        issues.push({
          kind: 'revoked',
          id: 'revoked',
          severity: 'critical',
          message: `Revoked by AY Claude${why}`,
        });
      }
    }

    let filesScanned = 0;
    let truncated = false;
    try {
      const scan = await scanSkillDir(item.real, { remoteRules });
      filesScanned = scan.filesScanned;
      truncated = scan.truncated;
      issues.push(...scan.findings.map(toIssue));
    } catch (error) {
      warnings.push(`Could not scan ${item.paths[0]}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (truncated) {
      warnings.push(`${item.paths[0]} has more than ${filesScanned} files. Only the first ${filesScanned} were checked.`);
    }

    skills.push({
      name: item.name,
      path: item.paths[0],
      alsoAt: item.paths.slice(1),
      scope: item.scope,
      agents: agentsForDisplay(item.agentIds, detectedIds),
      tracked: entry !== null,
      lockKey: entry ? `${entry.owner}/${entry.repo}@${entry.slug}` : null,
      commit: identity?.commit ?? null,
      integrity,
      status: issues.length > 0 ? 'flagged' : 'clean',
      issues,
      filesScanned,
      truncated,
    });
  }

  const flagged = skills.filter((s) => s.status === 'flagged').length;
  const tracked = skills.filter((s) => s.tracked).length;
  return {
    skills,
    warnings,
    summary: {
      skills: skills.length,
      flagged,
      tracked,
      untracked: skills.length - tracked,
      agentsDetected: detected.map((a) => a.id),
      foldersScanned: candidates.length + (existsSync(pluginsDir) ? 1 : 0),
    },
    remote: {
      revocations: revocationResult.source,
      revocationSignature,
      revocationCount: revocations?.revocations.length ?? 0,
      iocRules: iocResult.source,
      iocRuleCount: remoteRules.length,
    },
  };
}

/** Keep a path short for people: `~/` for home, relative for the project. */
export function displayPath(path: string, roots: Roots): string {
  const abs = resolve(path);
  const project = resolve(roots.projectRoot);
  const home = resolve(roots.home);
  if (abs === project) return '.';
  if (abs.startsWith(project + sep)) return `.${sep}${relative(project, abs)}`;
  if (abs === home) return '~';
  if (abs.startsWith(home + sep)) return `~${sep}${relative(home, abs)}`;
  return abs;
}
