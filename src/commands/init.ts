import chalk from 'chalk';
import { existsSync } from 'fs';
import { mkdir, readdir, writeFile } from 'fs/promises';
import { join, resolve } from 'path';
import { ensureDir, getClaudePaths } from '../utils/paths.js';
import { CLIError } from '../utils/errors.js';
import { NAME_MAX } from '../core/lint.js';

export interface InitOptions {
  global?: boolean;
  local?: boolean;
}

const NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function skillTemplate(name: string): string {
  return `---
name: ${name}
description: Describe what this skill does and when an agent should load it. Replace this line before you publish.
---

# ${name}

## When to use

Say which requests should trigger this skill.

## Steps

1. Describe the first step.
2. Describe the next step.

## Notes

Keep this file short. Put long reference material in separate files next to it and link to them.
`;
}

export function readmeTemplate(name: string): string {
  return `# ${name}

A skill for AI coding agents. The skill itself is in SKILL.md.

## Check it

    ayclaude lint .

## Publish it

1. Put this folder under .claude/skills/ in your project, so the path is .claude/skills/${name}/SKILL.md.
2. Sign in with \`ayclaude login\`.
3. From the project root run \`ayclaude push\` and pick this skill.

Only SKILL.md is read by agents. This README is for people.
`;
}

/** `ayclaude init my-skill`: create ./my-skill/SKILL.md and a README. */
export async function scaffoldSkill(name: string, cwd: string = process.cwd()): Promise<string> {
  if (name.length > NAME_MAX || !NAME_PATTERN.test(name)) {
    throw new CLIError(
      `"${name}" is not a valid skill name.`,
      'ERR_INVALID_ARGUMENT',
      1,
      `Use lowercase letters, numbers and single hyphens, at most ${NAME_MAX} characters. Example: my-skill`,
    );
  }
  const dir = resolve(cwd, name);
  if (existsSync(dir) && (await readdir(dir)).length > 0) {
    throw new CLIError(`The folder ${name}/ already exists and is not empty.`, 'ERR_EXISTS', 1, 'Pick another name or remove the folder first.');
  }
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'SKILL.md'), skillTemplate(name));
  await writeFile(join(dir, 'README.md'), readmeTemplate(name));
  return dir;
}

export async function initCommand(nameOrOptions?: string | InitOptions, maybeOptions: InitOptions = {}) {
  const name = typeof nameOrOptions === 'string' ? nameOrOptions : undefined;
  const options = (typeof nameOrOptions === 'object' && nameOrOptions !== null ? nameOrOptions : maybeOptions) ?? {};

  if (name !== undefined) {
    const dir = await scaffoldSkill(name);
    console.log(chalk.green(`\nCreated skill ${name}`));
    console.log(chalk.gray(`  ${join(dir, 'SKILL.md')}`));
    console.log(chalk.gray(`  ${join(dir, 'README.md')}\n`));
    console.log(chalk.blue('Next steps:'));
    console.log(chalk.gray(`  Edit ${name}/SKILL.md and write a real description`));
    console.log(chalk.gray(`  ayclaude lint ${name}           # Check it offline`));
    console.log(chalk.gray('  ayclaude push                  # Publish it (from .claude/skills/)\n'));
    return;
  }

  const scope = options.local ? 'local' : options.global ? 'global' : 'local';

  console.log(chalk.blue(`\nInitializing AY Claude CLI (${scope} scope)...\n`));

  const paths = getClaudePaths();
  const baseDir = scope === 'global' ? paths.global : paths.local;

  await ensureDir(join(baseDir, 'skills'));
  await ensureDir(join(baseDir, 'agents'));
  await ensureDir(join(baseDir, 'commands'));
  await ensureDir(join(baseDir, 'hooks'));
  await ensureDir(join(baseDir, 'plugins'));
  await ensureDir(join(baseDir, 'mcps'));
  await ensureDir(join(baseDir, 'settings'));

  const registry = { packages: [], version: '1.0.0' };
  await writeFile(join(baseDir, 'registry.json'), JSON.stringify(registry, null, 2));

  console.log(chalk.green(`Initialized AY Claude CLI`));
  console.log(chalk.gray(`  Location: ${baseDir}\n`));
  console.log(chalk.blue('Next steps:'));
  console.log(chalk.gray('  ay-claude search "automation"  # Find packages'));
  console.log(chalk.gray('  ay-claude install <package>     # Install a package'));
  console.log(chalk.gray('  ay-claude list                 # List installed packages\n'));
}
