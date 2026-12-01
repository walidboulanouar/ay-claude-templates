import { resolve } from 'path';
import { parseAgentIds } from '../core/agent-select.js';
import { fetchSnapshot, isAudited, parseSkillRef } from '../core/snapshot.js';
import { CLIError } from '../utils/errors.js';

/**
 * `ayc use owner/repo@skill`: print the audited SKILL.md to stdout without
 * installing anything. The download is SHA-256 verified like an install.
 * Notices go to stderr so stdout can be piped straight into an agent.
 * `--agent` is accepted so the same command line works for every agent.
 */
export async function useCommand(ref: string, options: { agent?: string[] }): Promise<void> {
  if (options.agent && options.agent.length > 0) parseAgentIds(options.agent);

  const parsed = parseSkillRef(ref, resolve);
  if (parsed.type !== 'remote' || !parsed.slug) {
    throw new CLIError(
      `"${ref}" is not a skill reference.`,
      'ERR_USAGE',
      1,
      'Expected owner/repo@skill, for example: ayc use octo/repo@my-skill',
    );
  }

  const bundle = await fetchSnapshot(parsed.owner!, parsed.repo!, parsed.slug, (metadata) => {
    if (!isAudited(metadata)) {
      throw new CLIError(
        `${parsed.owner}/${parsed.repo}@${parsed.slug} has no audited snapshot (status: ${metadata.audit_status}).`,
        'ERR_NOT_AUDITED',
        1,
        'Only audited skills can be printed.',
      );
    }
  });

  const skillMd = bundle.files.find((f) => f.path === 'SKILL.md')
    ?? bundle.files.find((f) => f.path.toLowerCase() === 'skill.md');
  if (!skillMd) {
    throw new CLIError('This snapshot has no SKILL.md.', 'ERR_NOT_FOUND');
  }

  const commit = String(bundle.metadata.commit_sha ?? '').slice(0, 7);
  console.error(`# ${parsed.owner}/${parsed.repo}@${parsed.slug} ${commit ? `commit ${commit} ` : ''}sha256 ${bundle.sha256}`);
  process.stdout.write(skillMd.contents.endsWith('\n') ? skillMd.contents : `${skillMd.contents}\n`);
}
