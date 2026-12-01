import { afterEach, describe, expect, it, vi } from 'vitest';
import { installPacks, parsePack, parsePackRef } from '../core/packs.js';

describe('parsePackRef', () => {
  it.each([
    ['https://www.ayclaude.com/p/abcd2345', 'abcd2345'],
    ['https://ayclaude.com/p/abcd2345', 'abcd2345'],
    ['http://www.ayclaude.com/p/abcd2345/', 'abcd2345'],
    ['https://www.ayclaude.com/p/abcd2345?utm=x#top', 'abcd2345'],
    ['HTTPS://WWW.AYCLAUDE.COM/p/abcd2345', 'abcd2345'],
    ['p/abcd2345', 'abcd2345'],
    ['p/abcd2345/', 'abcd2345'],
    ['  p/abcd2345  ', 'abcd2345'],
  ])('reads the id from %s', (ref, id) => {
    expect(parsePackRef(ref)).toBe(id);
  });

  it.each([
    'octo/repo',
    'octo/repo@skill',
    './p/abcd2345',
    '/p/abcd2345',
    'p/ab', // too short
    'p/ABCD2345', // ids are lower case
    'p/abcd-2345',
    'p/abcd2345/extra',
    'https://evil.example/p/abcd2345',
    'https://www.ayclaude.com.evil.example/p/abcd2345',
    'https://www.ayclaude.com/skills/abcd2345',
    'https://www.ayclaude.com/p/',
    'ftp://www.ayclaude.com/p/abcd2345',
    'https://www.ayclaude.com/p/abcd2345/../../x',
    '',
  ])('does not take %j for a pack', (ref) => {
    expect(parsePackRef(ref)).toBeNull();
  });

  it('accepts another host only when the caller names it', () => {
    expect(parsePackRef('http://127.0.0.1/p/abcd2345')).toBeNull();
    expect(parsePackRef('http://127.0.0.1/p/abcd2345', ['127.0.0.1'])).toBe('abcd2345');
  });
});

describe('parsePack', () => {
  const good = { title: 'Starter', author: { name: 'Alice' }, items: [{ ref: 'octo/repo@alpha', name: 'Alpha', commit_sha: 'ABCDEF1', state: 'ok', installable: true }] };

  it('keeps what the CLI needs and lower-cases the commit', () => {
    expect(parsePack(good, 'abcd2345')).toEqual({
      id: 'abcd2345',
      title: 'Starter',
      author: 'Alice',
      items: [{ ref: 'octo/repo@alpha', name: 'Alpha', commit_sha: 'abcdef1', state: 'ok', installable: true }],
    });
  });

  it('treats anything but installable: true as not installable', () => {
    const pack = parsePack({ ...good, items: [{ ...good.items[0], installable: 'yes' }, { ...good.items[0], installable: undefined }] }, 'abcd2345');
    expect(pack.items.map((i) => i.installable)).toEqual([false, false]);
  });

  it.each([
    ['not an object', null],
    ['no items', { title: 'x' }],
    ['no title', { items: [] }],
    ['an item that is not an object', { title: 'x', items: ['octo/repo@alpha'] }],
    ['a ref with shell syntax', { title: 'x', items: [{ ref: 'octo/repo@alpha; rm -rf ~', commit_sha: 'abcdef1' }] }],
    ['a ref with a path in the owner', { title: 'x', items: [{ ref: '../repo@alpha', commit_sha: 'abcdef1' }] }],
    ['no commit', { title: 'x', items: [{ ref: 'octo/repo@alpha' }] }],
    ['a commit that is not hex', { title: 'x', items: [{ ref: 'octo/repo@alpha', commit_sha: 'latest' }] }],
  ])('refuses %s', (_name, data) => {
    let thrown: unknown;
    try {
      parsePack(data, 'abcd2345');
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({ code: 'ERR_FORMAT' });
  });
});

describe('installPacks (with the install function replaced)', () => {
  const savedExit = process.exitCode;
  afterEach(() => {
    process.exitCode = savedExit ?? 0;
    vi.restoreAllMocks();
  });

  const pack = (items: Array<Record<string, unknown>>) => ({ title: 'Starter', author: { name: 'Alice' }, items });
  const item = (slug: string, commit: string, extra: Record<string, unknown> = {}) => ({
    ref: `octo/repo@${slug}`,
    commit_sha: commit,
    state: 'ok',
    installable: true,
    ...extra,
  });
  const quiet = () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  };

  it('calls the install function once per item, pinned to its commit, with the agents chosen once', async () => {
    quiet();
    const install = vi.fn(async () => {});
    const pick = vi.fn(async () => [{ id: 'cursor', name: 'Cursor', projectDir: '.agents/skills/', globalDir: null }]);
    await installPacks(['p/abcd2345'], { local: true, agent: ['cursor'] }, install, {
      getPack: async () => pack([item('alpha', 'a'.repeat(40)), item('beta', 'b'.repeat(40))]),
      resolveAgents: pick,
      log: () => {},
    });
    expect(pick).toHaveBeenCalledTimes(1);
    expect(install.mock.calls).toEqual([
      [[`octo/repo@alpha#${'a'.repeat(40)}`], { local: true, agent: ['cursor'], allAgents: false, noAgentPrompt: true, version: undefined }],
      [[`octo/repo@beta#${'b'.repeat(40)}`], { local: true, agent: ['cursor'], allAgents: false, noAgentPrompt: true, version: undefined }],
    ]);
  });

  it('installs nothing when any item cannot be installed', async () => {
    quiet();
    const install = vi.fn(async () => {});
    await installPacks(['p/abcd2345'], {}, install, {
      getPack: async () => pack([item('alpha', 'a'.repeat(40)), item('beta', 'b'.repeat(40), { state: 'hidden', installable: false })]),
      resolveAgents: vi.fn(),
      log: () => {},
    });
    expect(install).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it('exits non-zero when one item fails, and keeps going with the rest', async () => {
    quiet();
    process.exitCode = 0;
    const install = vi.fn(async (refs: string[]) => {
      if (refs[0].startsWith('octo/repo@alpha')) process.exitCode = 1; // what a failed install does
    });
    await installPacks(['p/abcd2345'], {}, install, {
      getPack: async () => pack([item('alpha', 'a'.repeat(40)), item('beta', 'b'.repeat(40))]),
      resolveAgents: async () => [{ id: 'claude-code', name: 'Claude Code', projectDir: '.claude/skills/', globalDir: '~/.claude/skills/' }],
      log: () => {},
    });
    expect(install).toHaveBeenCalledTimes(2);
    expect(process.exitCode).toBe(1);
  });

  it('leaves a clean exit code alone when everything installs', async () => {
    process.exitCode = 0;
    await installPacks(['p/abcd2345'], {}, vi.fn(async () => {}), {
      getPack: async () => pack([item('alpha', 'a'.repeat(40))]),
      resolveAgents: async () => [{ id: 'claude-code', name: 'Claude Code', projectDir: '.claude/skills/', globalDir: '~/.claude/skills/' }],
      log: () => {},
    });
    expect(process.exitCode).toBe(0);
  });

  it('refuses a pack mixed with other arguments, --version and --frozen, before any request', async () => {
    const getPack = vi.fn();
    const install = vi.fn();
    await expect(installPacks(['p/abcd2345', 'octo/repo@alpha'], {}, install, { getPack })).rejects.toMatchObject({ code: 'ERR_USAGE' });
    await expect(installPacks(['p/abcd2345'], { version: '1' }, install, { getPack })).rejects.toMatchObject({ code: 'ERR_USAGE' });
    await expect(installPacks(['p/abcd2345'], { frozen: true }, install, { getPack })).rejects.toMatchObject({ code: 'ERR_USAGE' });
    expect(getPack).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
  });
});
