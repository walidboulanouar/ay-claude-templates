import chalk from 'chalk';
import { getRoots, type InstallScope } from '../core/agent-targets.js';
import { lockPath, readLock, type LockEntry } from '../core/lockfile.js';
import { fetchRevocations, matchRevocation } from '../core/revocations.js';
import { sanitizeName } from '../core/snapshot.js';
import { CLIError } from '../utils/errors.js';
import { reinstallLocked } from './install.js';

export interface RestoreOptions {
  global?: boolean;
  local?: boolean;
}

/** Entries whose `owner/repo@slug`, slug or folder name equals `query`. */
export function matchLockEntries(entries: LockEntry[], query: string): LockEntry[] {
  const q = query.trim();
  return entries.filter(
    (e) => `${e.owner}/${e.repo}@${e.slug}` === q || e.slug === q || sanitizeName(e.slug) === q,
  );
}

/**
 * `ayc restore <skill>`: reinstall the snapshot the lockfile pins, replacing a
 * copy that changed on disk. Refuses a revoked skill and a snapshot the catalog
 * no longer serves.
 */
export async function restoreCommand(skill: string, options: RestoreOptions = {}): Promise<void> {
  const roots = getRoots();
  const scopes: InstallScope[] = options.local ? ['local'] : options.global ? ['global'] : ['local', 'global'];

  const hits: Array<{ scope: InstallScope; entry: LockEntry }> = [];
  for (const scope of scopes) {
    const lock = await readLock(lockPath(scope, roots));
    if (!lock) continue;
    for (const entry of matchLockEntries(Object.values(lock.skills), skill)) hits.push({ scope, entry });
  }

  if (hits.length === 0) {
    throw new CLIError(
      `"${skill}" is not in a lockfile, so there is no locked copy to restore.`,
      'ERR_NOT_FOUND',
      1,
      'Run ayc audit to see what is tracked. To install it fresh: ayc add owner/repo@skill',
    );
  }
  if (hits.length > 1) {
    throw new CLIError(
      `"${skill}" matches more than one locked skill: ${hits.map((h) => `${h.entry.owner}/${h.entry.repo}@${h.entry.slug} (${h.scope})`).join(', ')}.`,
      'ERR_USAGE',
      1,
      'Use the full owner/repo@skill name, and --local or --global.',
    );
  }

  const { scope, entry } = hits[0];
  const label = `${entry.owner}/${entry.repo}@${entry.slug}`;

  const revocations = await fetchRevocations({ home: roots.home });
  if (revocations.warning) console.error(chalk.yellow(`warning: ${revocations.warning}`));
  if (revocations.data) {
    const hit = matchRevocation(revocations.data, { owner: entry.owner, repo: entry.repo, slug: entry.slug, commit: entry.commit || null });
    if (hit) {
      throw new CLIError(
        `${label} has been revoked by AY Claude${hit.reason ? `: ${hit.reason}` : '.'}`,
        'ERR_REVOKED',
        1,
        `Do not restore it. Remove it with: ayc remove ${entry.slug}${scope === 'global' ? ' --global' : ''}`,
      );
    }
  }

  await reinstallLocked(entry, scope);
  console.log(chalk.green(`Restored ${label} from the locked snapshot (${scope}).`));
  console.log(chalk.dim('Check the result with: ayc audit'));
}
