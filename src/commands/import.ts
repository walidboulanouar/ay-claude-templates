import chalk from 'chalk';
import { existsSync } from 'fs';
import { readFile } from 'fs/promises';
import { resolve } from 'path';
import { resolveAgents } from '../core/agent-select.js';
import { getRoots, hashFiles } from '../core/agent-targets.js';
import { lockKey, lockPath, readLock, emptyLock, writeLock, type LockEntry } from '../core/lockfile.js';
import { fetchSnapshot, isAudited } from '../core/snapshot.js';
import { CLIError } from '../utils/errors.js';
import { detectScope } from '../utils/paths.js';

/** One skill from a skills.sh `skills-lock.json`. */
export interface ForeignSkill {
  name: string;
  source: string | null;
  sourceType: string | null;
  computedHash: string | null;
  commit: string | null;
}

/**
 * Read a skills.sh lockfile (version 2: `{ version, skills: { <name>: { source,
 * sourceType, computedHash, commit } } }`). An array of entries with a `name`
 * field is accepted too.
 */
export function parseSkillsLock(raw: string): ForeignSkill[] {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new CLIError('The file is not valid JSON.', 'ERR_FORMAT');
  }
  const skills = (data as { skills?: unknown } | null)?.skills;
  if (!skills || typeof skills !== 'object') {
    throw new CLIError('Not a skills.sh lockfile: no "skills" section.', 'ERR_FORMAT');
  }

  const pairs: Array<[string, Record<string, unknown>]> = Array.isArray(skills)
    ? skills
        .filter((s): s is Record<string, unknown> => Boolean(s) && typeof s === 'object')
        .map((s) => [String(s.name ?? s.skill ?? ''), s])
    : Object.entries(skills as Record<string, unknown>)
        .filter(([, s]) => Boolean(s) && typeof s === 'object')
        .map(([name, s]) => [name, s as Record<string, unknown>]);

  const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
  return pairs
    .filter(([name]) => name)
    .map(([name, s]) => ({
      name,
      source: str(s.source),
      sourceType: str(s.sourceType),
      computedHash: str(s.computedHash),
      commit: str(s.commit),
    }));
}

/** `owner/repo` from `owner/repo`, a GitHub URL, or null when the source is not on GitHub. */
export function githubRepo(source: string | null, sourceType: string | null): { owner: string; repo: string } | null {
  if (!source) return null;
  if (sourceType && sourceType !== 'github') return null;
  const url = source.match(/^(?:https?:\/\/)?github\.com\/([^/\s]+)\/([^/\s#]+?)(?:\.git)?(?:[/#].*)?$/);
  if (url) return { owner: url[1], repo: url[2] };
  const short = source.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  if (short) return { owner: short[1], repo: short[2] };
  return null;
}

/**
 * `ayc import skills-lock.json`: map each skills.sh entry to an audited AY
 * Claude snapshot and write it to the ayc lockfile. Entries we have no audited
 * snapshot for are listed and left out. Nothing is installed.
 */
export async function importCommand(
  file: string,
  options: { global?: boolean; local?: boolean; agent?: string[]; allAgents?: boolean },
): Promise<void> {
  const path = resolve(file);
  if (!existsSync(path)) {
    throw new CLIError(`File not found: ${path}`, 'ERR_NOT_FOUND');
  }
  const foreign = parseSkillsLock(await readFile(path, 'utf-8'));
  if (foreign.length === 0) {
    console.log(chalk.yellow('No skills in that lockfile.'));
    return;
  }

  const scope = options.local ? 'local' : options.global ? 'global' : detectScope();
  const roots = getRoots();
  const agents = await resolveAgents({ agent: options.agent, allAgents: options.allAgents, noPrompt: true });
  const targets = agents.map((a) => a.id);

  const target = lockPath(scope, roots);
  const lock = (await readLock(target)) ?? emptyLock();

  const imported: string[] = [];
  const missing: Array<{ name: string; reason: string }> = [];
  const moved: string[] = [];

  for (const skill of foreign) {
    const repo = githubRepo(skill.source, skill.sourceType);
    if (!repo) {
      missing.push({ name: skill.name, reason: `source is not a GitHub repo (${skill.source ?? 'none'})` });
      continue;
    }

    try {
      const bundle = await fetchSnapshot(repo.owner, repo.repo, skill.name);
      if (!isAudited(bundle.metadata)) {
        missing.push({ name: skill.name, reason: `no audited snapshot (status: ${bundle.metadata.audit_status})` });
        continue;
      }
      const entry: LockEntry = {
        owner: repo.owner,
        repo: repo.repo,
        slug: bundle.slug,
        commit: bundle.manifest.commit,
        sha256: bundle.sha256,
        signature: bundle.manifest.signature,
        keyId: bundle.manifest.key_id,
        approvedAt: bundle.manifest.approved_at,
        license: bundle.manifest.license,
        targets,
        tree: hashFiles(bundle.files),
      };
      lock.skills[lockKey(entry.owner, entry.repo, entry.slug)] = entry;
      imported.push(`${repo.owner}/${repo.repo}@${entry.slug}`);
      if (skill.commit && skill.commit !== bundle.metadata.commit_sha) {
        moved.push(`${skill.name}: skills.sh ${skill.commit.slice(0, 7)}, audited here ${String(bundle.metadata.commit_sha).slice(0, 7)}`);
      }
    } catch (error) {
      if (error instanceof CLIError && (error.code === 'ERR_NOT_FOUND' || error.code === 'ERR_NOT_AUDITED' || error.code === 'ERR_MANIFEST')) {
        missing.push({ name: skill.name, reason: 'no audited snapshot' });
        continue;
      }
      throw error; // network or server trouble: stop instead of writing a partial lockfile
    }
  }

  if (imported.length > 0) await writeLock(target, lock);

  console.log(chalk.blue(`Imported ${imported.length} of ${foreign.length} skill(s) into ${target}`));
  for (const name of imported) console.log(`  ${chalk.green('+')} ${name}`);
  for (const note of moved) console.log(chalk.dim(`    commit differs (${note})`));

  if (missing.length > 0) {
    console.log(chalk.yellow(`\nNo audited snapshot here for ${missing.length} skill(s):`));
    for (const m of missing) console.log(`  ${chalk.yellow('-')} ${m.name}  ${chalk.dim(m.reason)}`);
  }
  if (imported.length > 0) {
    console.log(chalk.dim('\nInstall them with: ayc install'));
  }
}
