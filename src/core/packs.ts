import chalk from 'chalk';
import type { InstallCommandOptions } from '../commands/install.js';
import { CLIError } from '../utils/errors.js';
import { resolveAgents } from './agent-select.js';
import { getAPIClient } from './api-client.js';

/**
 * Packs: `ayclaude add https://www.ayclaude.com/p/<id>` (or `ayclaude add p/<id>`)
 * installs a named list of skills, each pinned to one audited commit.
 *
 * The pack link only names skills and commits. Every item goes through the same
 * install function as `ayclaude add owner/repo@skill`, so the usual checks run for
 * each one: the audit status, the snapshot SHA-256, safe paths, and the commit
 * pin (`owner/repo@skill#<commit>` fails when the catalog serves another commit).
 * Nothing here writes files or skips a check.
 */

const PACK_ID = /^[a-z0-9]{6,20}$/;
const COMMIT = /^[0-9a-f]{7,40}$/i;
const ITEM_REF = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}@[A-Za-z0-9._-]{1,100}(?:\/[A-Za-z0-9._-]{1,100}){0,4}$/;
const PACK_HOSTS = ['ayclaude.com', 'www.ayclaude.com'];

/**
 * The pack id in `https://www.ayclaude.com/p/<id>` or `p/<id>`, or null when the
 * argument is not a pack. Only the id is used: the CLI always asks its own
 * configured API, never the host in a pasted link, so a link cannot point the CLI
 * somewhere else. `extraHosts` lets tests and mock servers name another host.
 */
export function parsePackRef(ref: string, extraHosts: string[] = []): string | null {
  const text = ref.trim();
  const short = /^p\/([a-z0-9]{6,20})\/?$/.exec(text);
  if (short) return short[1];
  if (!/^https?:\/\//i.test(text)) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (![...PACK_HOSTS, ...extraHosts].includes(url.hostname.toLowerCase())) return null;
  const match = /^\/p\/([a-z0-9]{6,20})\/?$/.exec(url.pathname);
  return match ? match[1] : null;
}

export interface PackItem {
  /** `owner/repo@skill`, as `ayclaude add` takes it. */
  ref: string;
  name: string;
  /** The pinned commit. */
  commit_sha: string;
  /** ok, moved, revoked, hidden or not_approved. */
  state: string;
  installable: boolean;
}

export interface Pack {
  id: string;
  title: string;
  author: string;
  items: PackItem[];
}

/** Check what the API sent before trusting any of it. */
export function parsePack(data: unknown, id: string): Pack {
  const bad = (why: string): never => {
    throw new CLIError(`The pack ${id} came back in a form this CLI does not understand (${why}).`, 'ERR_FORMAT', 1, 'Update the CLI: npm i -g @ay-claude/cli');
  };
  if (!data || typeof data !== 'object') return bad('not an object');
  const raw = data as Record<string, unknown>;
  if (typeof raw.title !== 'string' || !Array.isArray(raw.items)) return bad('no title or items');
  const items: PackItem[] = [];
  for (const entry of raw.items as unknown[]) {
    if (!entry || typeof entry !== 'object') return bad('an item is not an object');
    const item = entry as Record<string, unknown>;
    if (typeof item.ref !== 'string' || !ITEM_REF.test(item.ref)) return bad('an item has no valid skill reference');
    if (typeof item.commit_sha !== 'string' || !COMMIT.test(item.commit_sha)) return bad(`${item.ref} has no pinned commit`);
    items.push({
      ref: item.ref,
      name: typeof item.name === 'string' ? item.name : item.ref,
      commit_sha: item.commit_sha.toLowerCase(),
      state: typeof item.state === 'string' ? item.state : 'unknown',
      installable: item.installable === true,
    });
  }
  const author = raw.author && typeof raw.author === 'object' ? (raw.author as Record<string, unknown>).name : undefined;
  return { id, title: raw.title, author: typeof author === 'string' ? author : 'unknown', items };
}

export interface PackDeps {
  /** Fetch the pack JSON. Default: GET /api/packs/:id on the configured API. */
  getPack?: (id: string) => Promise<unknown>;
  /** Agent choice, made once for the whole pack. Default: the same rules as `add`. */
  resolveAgents?: typeof resolveAgents;
  /** Extra hosts a pack link may name (tests). */
  hosts?: string[];
  log?: (line: string) => void;
}

const STATE_TEXT: Record<string, string> = {
  moved: 'the catalog now serves a newer version, so this pinned commit cannot be installed',
  revoked: 'revoked',
  hidden: 'no longer listed',
  not_approved: 'not approved',
};

/** `ayclaude add <pack link>...` The `install` argument is the normal install command; each skill goes through it. */
export async function installPacks(
  packages: string[],
  options: InstallCommandOptions,
  install: (packages: string[], options: InstallCommandOptions) => Promise<void>,
  deps: PackDeps = {},
): Promise<void> {
  const ids = packages.map((ref) => parsePackRef(ref, deps.hosts));
  if (ids.some((id) => id === null)) {
    throw new CLIError(
      'A pack link installs on its own and cannot be mixed with other skills.',
      'ERR_USAGE',
      1,
      'Run the pack in one command and the other skills in another.',
    );
  }
  if (options.version) {
    throw new CLIError('--version does not apply to a pack: every skill in it is pinned to one commit.', 'ERR_USAGE');
  }
  if (options.frozen) {
    throw new CLIError('--frozen installs the lockfile and takes no package arguments.', 'ERR_USAGE');
  }
  for (const id of ids as string[]) await installPack(id, options, install, deps);
}

export async function installPack(
  id: string,
  options: InstallCommandOptions,
  install: (packages: string[], options: InstallCommandOptions) => Promise<void>,
  deps: PackDeps = {},
): Promise<void> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const fetchPack = deps.getPack ?? ((packId: string) => getAPIClient().getPack(packId));

  let data: unknown;
  try {
    data = await fetchPack(id);
  } catch (error) {
    if (error instanceof CLIError && error.code === 'ERR_NOT_FOUND') {
      throw new CLIError(`No pack with the id ${id}.`, 'ERR_NOT_FOUND', 1, 'Check the link. The author may have deleted the pack.');
    }
    throw error;
  }
  const pack = parsePack(data, id);
  if (pack.items.length === 0) throw new CLIError(`The pack ${id} has no skills.`, 'ERR_NOT_FOUND');

  log(chalk.blue(`Pack "${pack.title}" by ${pack.author}: ${pack.items.length} skill(s), each pinned to an audited commit`));

  // Look before installing anything: a pack with a revoked or replaced skill installs nothing.
  const problems = pack.items.filter((item) => !item.installable);
  if (problems.length > 0) {
    for (const item of problems) {
      console.error(chalk.red(`  ${item.ref} (${item.commit_sha.slice(0, 7)}): ${STATE_TEXT[item.state] ?? `cannot be installed (${item.state})`}`));
    }
    console.error(chalk.red(`  Nothing was installed. Ask the pack's author to update ${id}.`));
    process.exitCode = 1;
    return;
  }

  // One agent choice for the whole pack, not one question per skill.
  const pick = deps.resolveAgents ?? resolveAgents;
  const agents = await pick({ agent: options.agent, allAgents: options.allAgents, noPrompt: options.noAgentPrompt });
  const agentIds = agents.map((a) => a.id);

  const before = process.exitCode;
  const failed: string[] = [];
  for (const item of pack.items) {
    process.exitCode = 0;
    await install([`${item.ref}#${item.commit_sha}`], {
      ...options,
      agent: agentIds,
      allAgents: false,
      noAgentPrompt: true,
      version: undefined,
    });
    if (process.exitCode !== 0 && process.exitCode !== undefined) failed.push(item.ref);
  }

  if (failed.length > 0) {
    process.exitCode = 1;
    console.error(chalk.red(`  ${failed.length} of ${pack.items.length} skill(s) in the pack did not install: ${failed.join(', ')}`));
  } else {
    process.exitCode = before ?? 0;
    log(chalk.green(`Installed all ${pack.items.length} skill(s) from the pack.`));
  }
}
