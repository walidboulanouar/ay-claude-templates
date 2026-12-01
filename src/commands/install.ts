import chalk from 'chalk';
import { existsSync, lstatSync } from 'fs';
import { cp, readlink, rm, symlink, writeFile } from 'fs/promises';
import ora, { type Ora } from 'ora';
import { basename, dirname, join, resolve } from 'path';
import { getAPIClient } from '../core/api-client.js';
import { resolveAgents } from '../core/agent-select.js';
import {
  getRoots,
  hashFiles,
  isOwnLink,
  planTargets,
  writeSkillToTargets,
  type InstallPlan,
  type InstallScope,
  type WriteResult,
} from '../core/agent-targets.js';
import { getAgent, type AgentDef, type Roots } from '../core/agents.js';
import { installSkillDependencies } from '../core/dependencies.js';
import { AuditLogger } from '../core/audit-logger.js';
import {
  lockEntryManifest,
  lockPath,
  readLock,
  upsertLockEntry,
  type LockEntry,
} from '../core/lockfile.js';
import { verifyManifestSignature } from '../core/manifest.js';
import { addToRegistry } from '../core/registry.js';
import { installPacks, parsePackRef } from '../core/packs.js';
import { reportInstall } from '../core/telemetry.js';
import { removeInstallArtifacts } from '../core/transaction.js';
import {
  fetchSnapshot,
  isAudited,
  parseSkillRef,
  sanitizeName,
  type SnapshotBundle,
} from '../core/snapshot.js';
import { CLIError, isVerbose } from '../utils/errors.js';
import { detectScope, ensureDir, getClaudePaths, getInstallDir } from '../utils/paths.js';

export interface InstallCommandOptions {
  global?: boolean;
  local?: boolean;
  type?: string;
  version?: string;
  skipDependencies?: boolean;
  yes?: boolean;
  /** `-a/--agent`, repeatable. */
  agent?: string[];
  /** `--all-agents` */
  allAgents?: boolean;
  /** `--frozen`: install exactly the lockfile, fail on any mismatch. */
  frozen?: boolean;
  /** Internal: never ask which agents (used by update). */
  noAgentPrompt?: boolean;
}

function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

interface Context {
  scope: InstallScope;
  roots: Roots;
  agents: AgentDef[];
  plan: InstallPlan;
  auditLogger: AuditLogger;
  options: InstallCommandOptions;
}

function buildContext(options: InstallCommandOptions, agents: AgentDef[], scope: InstallScope): Context {
  const roots = getRoots();
  const claudeSkillsDir = join(getInstallDir(scope), 'skills');
  const plan = planTargets(agents, scope, roots, claudeSkillsDir);
  return {
    scope,
    roots,
    agents,
    plan,
    auditLogger: new AuditLogger(getClaudePaths().global),
    options,
  };
}

function announce(ctx: Context): void {
  const claudeOnly = ctx.plan.links.length === 0 && ctx.agents.length === 1 && ctx.agents[0].id === 'claude-code';
  if (claudeOnly) {
    console.log(chalk.blue(`Installing to ${ctx.scope} location: ${getInstallDir(ctx.scope)}`));
    return;
  }
  console.log(chalk.blue(`Installing to ${ctx.scope} scope for ${ctx.agents.length} agent(s):`));
  console.log(chalk.dim(`  Real copy: ${ctx.plan.primary.skillsDir}`));
  for (const link of ctx.plan.links) {
    console.log(chalk.dim(`  Link:      ${link.skillsDir} (${link.agents.join(', ')})`));
  }
  if (ctx.plan.skipped.length > 0) {
    console.log(chalk.yellow(`  Skipped (no global folder): ${ctx.plan.skipped.join(', ')}`));
  }
}

/** Remove a symlink at the destination if it is one of ours, so a normal install can replace it. */
async function clearOwnLink(dest: string, ctx: Context): Promise<(() => Promise<void>) | null> {
  if (!isSymlink(dest)) return null;
  if (!isOwnLink(dest, ctx.scope, ctx.roots)) {
    throw new CLIError(`Destination is a symlink, refusing to write: ${dest}`, 'ERR_SECURITY');
  }
  const previous = await readlink(dest);
  await rm(dest, { force: true });
  return async () => {
    await symlink(previous, dest, 'dir').catch(() => {});
  };
}

async function recordInstall(
  ctx: Context,
  name: string,
  version: string,
  result: WriteResult,
): Promise<void> {
  await addToRegistry(
    {
      name,
      type: 'skill',
      version,
      installedAt: new Date().toISOString(),
      path: result.primaryPath,
      scope: ctx.scope,
      targets: result.targets,
    },
    ctx.scope,
  );
}

function printTargets(result: WriteResult): void {
  if (result.targets.length <= 1 && (result.targets[0]?.agents.length ?? 0) <= 1) return;
  for (const target of result.targets) {
    const who = target.agents.length > 0 ? ` [${target.agents.join(', ')}]` : '';
    console.log(chalk.dim(`  ${target.method === 'primary' ? 'copy ' : target.method.padEnd(7)} ${target.path}${who}`));
  }
}

/** Install a local folder. */
async function installLocal(ctx: Context, srcPath: string, spinner: Ora): Promise<void> {
  spinner.text = `Installing from local path: ${srcPath}`;

  if (!existsSync(srcPath)) {
    throw new CLIError(`Local path not found: ${srcPath}`, 'ERR_NOT_FOUND');
  }
  if (!existsSync(join(srcPath, 'SKILL.md'))) {
    throw new CLIError(
      `No SKILL.md found at ${srcPath}`,
      'ERR_NOT_FOUND',
      1,
      'Each skill directory must contain a SKILL.md file.',
    );
  }

  const skillName = sanitizeName(basename(srcPath));
  const destDir = join(ctx.plan.primary.skillsDir, skillName);
  const restoreLink = await clearOwnLink(destDir, ctx);

  let result;
  try {
    result = await writeSkillToTargets({
      name: skillName,
      plan: ctx.plan,
      populate: async (stageDir) => {
        await cp(srcPath, stageDir, { recursive: true });
        await writeFile(
          join(stageDir, '.claude-install.json'),
          JSON.stringify({
            name: skillName,
            type: 'skill',
            source: 'local',
            localPath: srcPath,
            installedAt: new Date().toISOString(),
            scope: ctx.scope,
            agents: ctx.plan.agentIds,
          }, null, 2),
        );
      },
    });
  } catch (error) {
    await restoreLink?.();
    throw error;
  }

  await recordInstall(ctx, skillName, 'local', result);
  spinner.succeed(`Installed ${skillName} from local path`);
  printTargets(result);

  // C01: dependency auto-install, after the transaction committed.
  await installSkillDependencies(result.primaryPath, skillName, {
    yes: ctx.options.yes,
    skipDependencies: ctx.options.skipDependencies,
  });
}

/** The signature fields of a lock entry: what a later `--frozen` install re-verifies. */
function manifestLockFields(bundle: SnapshotBundle): Pick<LockEntry, 'signature' | 'keyId' | 'approvedAt' | 'license'> {
  return {
    signature: bundle.manifest.signature,
    keyId: bundle.manifest.key_id,
    approvedAt: bundle.manifest.approved_at,
    license: bundle.manifest.license,
  };
}

/**
 * `--frozen`: the signature recorded in the lockfile must still verify against
 * the built-in keys, for the commit and SHA-256 the lockfile names. This catches
 * a lockfile that was edited after it was written. An entry from before signing
 * has no signature; it is still checked against the live signed manifest.
 */
function verifyLockedSignature(entry: LockEntry, label: string): void {
  if (!entry.signature) {
    console.error(chalk.yellow(`  ${label}: the lockfile has no signature for this entry; checking it against the signed manifest only.`));
    return;
  }
  const manifest = lockEntryManifest(entry);
  if (!manifest) {
    throw new CLIError(
      `Lockfile entry ${label} has a signature but not the fields needed to verify it.`,
      'ERR_LOCK',
      1,
      `Reinstall it with: ayc add ${label}`,
    );
  }
  verifyManifestSignature(manifest);
}

/** Write a fetched, verified snapshot to every target, then record it. */
async function installBundle(ctx: Context, bundle: SnapshotBundle, spinner: Ora): Promise<void> {
  const { owner, repo, metadata, files } = bundle;
  // The slug we asked for and verified against the signed manifest, not the one in the metadata: the API's
  // detail route can name the skill by its full owner/repo/slug.
  const skillName = sanitizeName(bundle.slug || repo);
  const destDir = join(ctx.plan.primary.skillsDir, skillName);

  spinner.text = `Installing ${owner}/${repo}@${bundle.slug}...`;
  const restoreLink = await clearOwnLink(destDir, ctx);

  let result;
  try {
    // S09 / C02: every path was validated before this point. Files go to a
    // staging folder, are verified by hash, then swapped in atomically. Links
    // are created last and verified too. Any failure restores every target.
    result = await writeSkillToTargets({
      name: skillName,
      plan: ctx.plan,
      expectedHash: hashFiles(files),
      populate: async (stageDir) => {
        for (const file of files) {
          const filePath = join(stageDir, file.path);
          await ensureDir(dirname(filePath));
          if (isSymlink(filePath)) {
            throw new CLIError(`Symlink detected at destination, refusing to write: ${filePath}`, 'ERR_SECURITY');
          }
          await writeFile(filePath, file.contents, 'utf-8');
        }
        await writeFile(
          join(stageDir, '.claude-install.json'),
          JSON.stringify({
            name: skillName,
            type: 'skill',
            source: 'remote',
            owner,
            repo,
            slug: bundle.slug,
            version: metadata.version,
            commit_sha: metadata.commit_sha,
            integrity_hash: metadata.integrity_hash,
            sha256: bundle.sha256,
            manifest_key_id: bundle.manifest.key_id,
            installedAt: new Date().toISOString(),
            scope: ctx.scope,
            agents: ctx.plan.agentIds,
          }, null, 2),
        );
      },
    });
  } catch (error) {
    await restoreLink?.();
    throw error;
  }

  await recordInstall(ctx, skillName, metadata.version, result);

  if (!ctx.options.frozen) {
    const entry: LockEntry = {
      owner,
      repo,
      slug: bundle.slug,
      commit: bundle.manifest.commit,
      sha256: bundle.sha256,
      ...manifestLockFields(bundle),
      targets: ctx.plan.agentIds,
      tree: result.hash,
    };
    try {
      await upsertLockEntry(lockPath(ctx.scope, ctx.roots), entry);
    } catch (error) {
      console.error(chalk.yellow(`  Could not update lockfile: ${error instanceof Error ? error.message : String(error)}`));
    }
  }

  await ctx.auditLogger.logInstall(
    `${owner}/${repo}`,
    'skill',
    true,
    undefined,
    { version: metadata.version, commit_sha: metadata.commit_sha, scope: ctx.scope },
  );

  // The detail route may return no `version`; the commit says exactly what was installed.
  const shortCommit = metadata.commit_sha?.slice(0, 7);
  const label = metadata.version || shortCommit || 'latest';
  spinner.succeed(
    `Installed ${chalk.green(skillName)}@${label}${metadata.version && shortCommit ? ` (${shortCommit})` : ''}`,
  );
  printTargets(result);

  // C01: dependency auto-install, after the transaction committed and the
  // spinner stopped. Deps are additive; a failure never rolls back the install.
  await installSkillDependencies(result.primaryPath, skillName, {
    yes: ctx.options.yes,
    skipDependencies: ctx.options.skipDependencies,
  });
}

function reportFailure(auditLogger: AuditLogger, ref: string, spinner: Ora, error: unknown): Promise<void> {
  const message = error instanceof CLIError ? error.message : (error instanceof Error ? error.message : String(error));
  spinner.fail(`Failed to install ${ref}`);
  console.error(chalk.red(`  ${message}`));
  if (error instanceof CLIError && error.suggestion) {
    console.error(chalk.dim(`  ${error.suggestion}`));
  }
  if (isVerbose() && error instanceof Error && error.stack) {
    console.error(chalk.dim(error.stack));
  }
  // A failed install (including integrity mismatch) must exit non-zero.
  process.exitCode = error instanceof CLIError ? error.exitCode : 1;
  return auditLogger.logInstall(ref, 'skill', false, message);
}

/**
 * `ayc add owner/repo` (no @skill): list the skills in that repo we can install.
 * Uses the audit listing for the repo, then keeps only skills with an audited snapshot.
 */
export async function listRepoSkills(owner: string, repo: string): Promise<string[]> {
  const api = getAPIClient();
  const audit = await api.getAudit(owner, repo);
  const entries: Array<{ slug?: string }> = Array.isArray(audit?.skills) ? audit.skills : [];
  const prefix = `${owner}/${repo}/`;

  const slugs = entries
    .map((s) => (typeof s.slug === 'string' ? s.slug : ''))
    .filter(Boolean)
    .map((s) => (s.startsWith(prefix) ? s.slice(prefix.length) : s));

  const installable: string[] = [];
  let notAudited = 0;
  for (const slug of slugs) {
    try {
      const metadata = await api.getSkill(owner, repo, slug);
      if (isAudited(metadata)) installable.push(slug);
      else notAudited += 1;
    } catch (error) {
      if (error instanceof CLIError && (error.code === 'ERR_NOT_FOUND' || error.code === 'ERR_NOT_AUDITED')) {
        notAudited += 1;
        continue;
      }
      throw error;
    }
  }

  if (installable.length === 0) {
    console.log(chalk.yellow(`No installable skills found in ${owner}/${repo}.`));
  } else {
    console.log(chalk.blue(`Skills in ${owner}/${repo} that you can install:`));
    for (const slug of installable) {
      console.log(`  ${chalk.green(slug)}  ${chalk.dim(`ayc add ${owner}/${repo}@${slug}`)}`);
    }
  }
  if (notAudited > 0) {
    console.log(chalk.dim(`  ${notAudited} more skill(s) in this repo have no audited snapshot and cannot be installed.`));
  }
  return installable;
}

/**
 * Put one locked skill back exactly as the lockfile says: the same agents, the
 * same audited snapshot. Fails (and writes nothing) when the catalog no longer
 * serves that snapshot. Used by `ayc restore`.
 */
export async function reinstallLocked(entry: LockEntry, scope: InstallScope): Promise<void> {
  const label = `${entry.owner}/${entry.repo}@${entry.slug}`;
  const agents = entry.targets.map((id) => getAgent(id)).filter((a): a is AgentDef => Boolean(a));
  if (agents.length === 0) {
    throw new CLIError(`Lockfile entry ${label} lists no known agents.`, 'ERR_LOCK', 1, 'Reinstall it with: ayc add ' + label + ' --agent <id>');
  }

  const spinner = ora(`Fetching the locked snapshot of ${label}...`).start();
  try {
    const bundle = await fetchSnapshot(entry.owner, entry.repo, entry.slug);
    if (bundle.sha256 !== entry.sha256) {
      throw new CLIError(
        `The catalog no longer serves the locked snapshot of ${label}.`,
        'ERR_INTEGRITY',
        1,
        `Lockfile has ${entry.sha256}, catalog has ${bundle.sha256}. The changed copy on disk was left alone.\n` +
          'To move to what the catalog serves now: ayc remove, then ayc add.',
      );
    }
    if (!isAudited(bundle.metadata)) {
      throw new CLIError(`${label} has no audited snapshot (status: ${bundle.metadata.audit_status}).`, 'ERR_NOT_AUDITED');
    }

    const ctx = buildContext({}, agents, scope);
    await installBundle(ctx, bundle, spinner);

    // The replaced copy is the one that failed the check. Do not keep it as a backup.
    const name = sanitizeName(bundle.metadata.slug || bundle.slug || entry.repo);
    for (const dir of [ctx.plan.primary.skillsDir, ...ctx.plan.links.map((l) => l.skillsDir)]) {
      await removeInstallArtifacts(dir, name);
    }
  } catch (error) {
    spinner.fail(`Could not restore ${label}`);
    throw error;
  }
}

/**
 * `ayc install` with no arguments: install what the lockfile says.
 *
 * `--frozen`: every entry is fetched and checked first (commit and snapshot
 * SHA-256 must match the lockfile exactly). Nothing is written unless all
 * entries pass. Without `--frozen`, a moved commit is accepted with a warning
 * and the lockfile is updated, but a changed snapshot at the same commit is
 * always a failure.
 */
export async function installFromLock(options: InstallCommandOptions): Promise<void> {
  const scope: InstallScope = options.local ? 'local' : options.global ? 'global' : detectScope();
  const roots = getRoots();
  const path = lockPath(scope, roots);
  const lock = await readLock(path);

  if (!lock) {
    throw new CLIError(
      `No lockfile found at ${path}.`,
      'ERR_LOCK',
      1,
      'Install a skill first (ayc add owner/repo@skill) or import one: ayc import skills-lock.json',
    );
  }

  const entries = Object.values(lock.skills);
  if (entries.length === 0) {
    console.log(chalk.yellow('Lockfile has no skills.'));
    return;
  }

  const overrideAgents = options.agent?.length || options.allAgents
    ? await resolveAgents({ agent: options.agent, allAgents: options.allAgents, noPrompt: true })
    : null;

  // Phase 1: fetch and verify everything. Nothing is written yet.
  const spinner = ora(`Verifying ${entries.length} locked skill(s)...`).start();
  const verified: Array<{ entry: LockEntry; bundle: SnapshotBundle }> = [];
  const problems: string[] = [];

  for (const entry of entries) {
    const label = `${entry.owner}/${entry.repo}@${entry.slug}`;
    try {
      if (options.frozen) verifyLockedSignature(entry, label);
      const bundle = await fetchSnapshot(entry.owner, entry.repo, entry.slug);
      const commitMoved = Boolean(entry.commit) && bundle.manifest.commit !== entry.commit;

      if (commitMoved && options.frozen) {
        throw new CLIError(
          `Commit mismatch for ${label}: lockfile has ${entry.commit}, catalog serves ${bundle.manifest.commit}.`,
          'ERR_LOCK',
        );
      }
      if (!commitMoved && bundle.sha256 !== entry.sha256) {
        throw new CLIError(
          `Snapshot hash mismatch for ${label}: lockfile has ${entry.sha256}, download is ${bundle.sha256}.`,
          'ERR_INTEGRITY',
        );
      }
      if (commitMoved) {
        console.error(chalk.yellow(`  ${label}: catalog moved from ${entry.commit.slice(0, 7)} to ${bundle.manifest.commit.slice(0, 7)}; updating the lockfile.`));
      }
      if (!isAudited(bundle.metadata)) {
        throw new CLIError(`${label} has no audited snapshot (status: ${bundle.metadata.audit_status}).`, 'ERR_NOT_AUDITED');
      }
      verified.push({ entry, bundle });
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
    }
  }

  if (problems.length > 0) {
    spinner.fail('Lockfile check failed. Nothing was installed.');
    for (const problem of problems) console.error(chalk.red(`  ${problem}`));
    process.exitCode = 1;
    return;
  }
  spinner.succeed(`Verified ${verified.length} locked skill(s)`);

  // Phase 2: write.
  const auditLogger = new AuditLogger(getClaudePaths().global);
  for (const { entry, bundle } of verified) {
    const agents = overrideAgents ?? entry.targets.map((id) => getAgent(id)).filter((a): a is AgentDef => Boolean(a));
    const label = `${entry.owner}/${entry.repo}@${entry.slug}`;
    const installSpinner = ora(`Installing ${label}...`).start();
    try {
      if (agents.length === 0) {
        throw new CLIError(`Lockfile entry ${label} lists no known agents.`, 'ERR_LOCK', 1, 'Pass --agent <id> to choose one.');
      }
      const ctx = buildContext(options, agents, scope);
      await installBundle(ctx, bundle, installSpinner);
    } catch (error) {
      await reportFailure(auditLogger, label, installSpinner, error);
    }
  }
}

export async function installCommand(packages: string[], options: InstallCommandOptions) {
  if (options.frozen && packages.length > 0) {
    throw new CLIError(
      '--frozen installs the lockfile and takes no package arguments.',
      'ERR_USAGE',
      1,
      'Run: ayc install --frozen',
    );
  }

  if (packages.length === 0) {
    if (options.frozen || existsLockFor(options)) {
      return installFromLock(options);
    }
    throw new CLIError(
      'Please specify at least one skill to install.',
      'ERR_USAGE',
      1,
      'Examples: ay-claude add owner/repo, ay-claude add owner/repo@skill, ay-claude add ./local/path\n' +
        'With a lockfile (ayc-lock.json) in this folder, "ayc install" installs from it.',
    );
  }

  // A pack link (https://www.ayclaude.com/p/<id> or p/<id>) installs its pinned skills one by one,
  // each through this same function (core/packs.ts).
  if (packages.some((ref) => parsePackRef(ref) !== null)) {
    return installPacks(packages, options, installCommand);
  }

  const scope: InstallScope = options.local ? 'local' : options.global ? 'global' : detectScope();

  // Refs that are only `owner/repo` list that repo's skills and install nothing.
  const toInstall: string[] = [];
  for (const ref of packages) {
    let parsed: ReturnType<typeof parseSkillRef>;
    try {
      parsed = parseSkillRef(ref, resolve);
    } catch {
      toInstall.push(ref); // reported with the normal failure output below
      continue;
    }
    if (parsed.type === 'remote' && !parsed.slug) {
      try {
        await listRepoSkills(parsed.owner!, parsed.repo!);
      } catch (error) {
        console.error(chalk.red(`  ${error instanceof Error ? error.message : String(error)}`));
        if (error instanceof CLIError && error.suggestion) console.error(chalk.dim(`  ${error.suggestion}`));
        process.exitCode = error instanceof CLIError ? error.exitCode : 1;
      }
    } else {
      toInstall.push(ref);
    }
  }
  if (toInstall.length === 0) return;

  const agents = await resolveAgents({
    agent: options.agent,
    allAgents: options.allAgents,
    noPrompt: options.noAgentPrompt,
  });
  const ctx = buildContext(options, agents, scope);
  announce(ctx);

  for (const ref of toInstall) {
    const spinner = ora(`Parsing ${ref}...`).start();

    try {
      const parsed = parseSkillRef(ref, resolve);

      if (parsed.type === 'local') {
        await installLocal(ctx, parsed.localPath!, spinner);
        continue;
      }

      const { owner, repo, slug, version } = parsed;
      const displayName = `${owner}/${repo}@${slug}`;

      spinner.text = `Fetching metadata for ${displayName}...`;
      const bundle = await fetchSnapshot(owner!, repo!, slug!, (metadata) => {
        const requestedVersion = version || options.version;
        if (requestedVersion && requestedVersion !== metadata.version && requestedVersion !== metadata.commit_sha) {
          throw new CLIError('The catalog does not serve the requested version.', 'ERR_VERSION', 1);
        }
        if (metadata.audit_status !== 'passed' && metadata.audit_status !== 'approved') {
          spinner.warn(`Skill ${displayName} audit status: ${metadata.audit_status}`);
          console.log(chalk.yellow('  This skill has not passed security audit.'));
          spinner.start(`Downloading ${displayName}...`);
        } else {
          spinner.text = `Downloading ${displayName}...`;
        }
      });

      await installBundle(ctx, bundle, spinner);
      // Install telemetry (core/telemetry.ts): starts a request and moves on, never waits for it.
      try {
        reportInstall({
          owner: owner!,
          repo: repo!,
          slug: bundle.metadata.slug || bundle.slug,
          commit: bundle.metadata.commit_sha,
          agents: ctx.plan.agentIds,
        });
      } catch {
        // Counting an install must never turn a finished install into a failure.
      }
    } catch (error) {
      await reportFailure(ctx.auditLogger, ref, spinner, error);
    }
  }
}

function existsLockFor(options: InstallCommandOptions): boolean {
  const scope: InstallScope = options.local ? 'local' : options.global ? 'global' : detectScope();
  return existsSync(lockPath(scope, getRoots()));
}
