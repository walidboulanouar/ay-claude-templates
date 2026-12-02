import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync } from 'fs';
import { mkdir, readFile, rm, writeFile } from 'fs/promises';
import { join } from 'path';
import { initCommand, scaffoldSkill } from '../commands/init.js';
import { lintSkill } from '../core/lint.js';
import { CLIError } from '../utils/errors.js';
import { tempDir } from './fixtures.js';

const made: string[] = [];
async function work(): Promise<string> {
  const dir = await tempDir('init');
  made.push(dir);
  return dir;
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  while (made.length) await rm(made.pop()!, { recursive: true, force: true });
});

describe('init <name>', () => {
  it('creates SKILL.md and README.md that pass lint', async () => {
    const cwd = await work();
    const dir = await scaffoldSkill('my-skill', cwd);
    expect(dir).toBe(join(cwd, 'my-skill'));
    const skill = await readFile(join(dir, 'SKILL.md'), 'utf-8');
    expect(skill.startsWith('---\nname: my-skill\ndescription: ')).toBe(true);
    const readme = await readFile(join(dir, 'README.md'), 'utf-8');
    expect(readme).toContain('ayclaude push');

    const report = await lintSkill(dir);
    expect(report.errors).toBe(0);
    expect(report.issues).toEqual([]);
    expect(report.name).toBe('my-skill');
  });

  it('rejects names lint would reject', async () => {
    const cwd = await work();
    for (const bad of ['My Skill', 'Upper', '-lead', 'trail-', 'a--b', '../escape', 'a/b', 'x'.repeat(65)]) {
      await expect(scaffoldSkill(bad, cwd)).rejects.toBeInstanceOf(CLIError);
    }
  });

  it('does not overwrite a folder that has files', async () => {
    const cwd = await work();
    await mkdir(join(cwd, 'my-skill'));
    await writeFile(join(cwd, 'my-skill', 'keep.txt'), 'mine');
    await expect(scaffoldSkill('my-skill', cwd)).rejects.toMatchObject({ code: 'ERR_EXISTS' });
    expect(await readFile(join(cwd, 'my-skill', 'keep.txt'), 'utf-8')).toBe('mine');
  });

  it('accepts an existing empty folder', async () => {
    const cwd = await work();
    await mkdir(join(cwd, 'my-skill'));
    await scaffoldSkill('my-skill', cwd);
    expect(existsSync(join(cwd, 'my-skill', 'SKILL.md'))).toBe(true);
  });

  it('initCommand with a name writes into the current directory', async () => {
    const cwd = await work();
    vi.spyOn(process, 'cwd').mockReturnValue(cwd);
    await initCommand('other-skill', {});
    expect(existsSync(join(cwd, 'other-skill', 'SKILL.md'))).toBe(true);
  });
});

describe('init with no name', () => {
  it('still sets up the local .claude folders', async () => {
    const cwd = await work();
    vi.spyOn(process, 'cwd').mockReturnValue(cwd);
    await initCommand({ local: true });
    expect(existsSync(join(cwd, '.claude', 'skills'))).toBe(true);
    expect(existsSync(join(cwd, '.claude', 'registry.json'))).toBe(true);
  });

  it('accepts (undefined, options) as commander passes it', async () => {
    const cwd = await work();
    vi.spyOn(process, 'cwd').mockReturnValue(cwd);
    await initCommand(undefined, { local: true });
    expect(existsSync(join(cwd, '.claude', 'registry.json'))).toBe(true);
  });
});
