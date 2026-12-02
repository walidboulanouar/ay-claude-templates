import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFile, rm, writeFile, mkdir } from 'fs/promises';
import { dirname } from 'path';
import { cachePath, fetchRemoteList, REMOTE_TTL_MS } from '../core/remote-cache.js';
import { matchRevocation, parseRevocations, type RevocationList } from '../core/revocations.js';
import { tempDir } from './fixtures.js';

const made: string[] = [];
async function home(): Promise<string> {
  const dir = await tempDir('cache');
  made.push(dir);
  return dir;
}
afterEach(async () => {
  while (made.length) await rm(made.pop()!, { recursive: true, force: true });
});

const parseList = (raw: unknown) => {
  const list = (raw as { list?: unknown })?.list;
  if (!Array.isArray(list)) throw new Error('bad shape');
  return list as string[];
};

describe('fetchRemoteList cache', () => {
  const base = (h: string, fetch: () => Promise<unknown>, extra: Record<string, unknown> = {}) => ({
    name: 'thing',
    home: h,
    label: 'thing list',
    fetch,
    parse: parseList,
    ...extra,
  });

  it('fetches once, writes the cache, and reuses it for an hour', async () => {
    const h = await home();
    const fetch = vi.fn().mockResolvedValue({ list: ['a'] });

    const first = await fetchRemoteList(base(h, fetch, { now: 1_000_000 }));
    expect(first).toEqual({ data: ['a'], source: 'network' });
    expect(JSON.parse(await readFile(cachePath(h, 'thing'), 'utf-8'))).toEqual({ fetchedAt: 1_000_000, data: { list: ['a'] } });

    const second = await fetchRemoteList(base(h, fetch, { now: 1_000_000 + REMOTE_TTL_MS - 1 }));
    expect(second).toEqual({ data: ['a'], source: 'cache' });
    expect(fetch).toHaveBeenCalledTimes(1);

    const third = await fetchRemoteList(base(h, fetch, { now: 1_000_000 + REMOTE_TTL_MS }));
    expect(third.source).toBe('network');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('falls back to an old cache with a warning when the fetch fails', async () => {
    const h = await home();
    await fetchRemoteList(base(h, async () => ({ list: ['old'] }), { now: 0 }));
    const result = await fetchRemoteList(base(h, async () => { throw new Error('boom'); }, { now: REMOTE_TTL_MS * 5 }));
    expect(result.data).toEqual(['old']);
    expect(result.source).toBe('stale-cache');
    expect(result.warning).toContain('boom');
    expect(result.warning).toContain('saved copy');
  });

  it('returns no data and a warning, never throws, with no cache', async () => {
    const h = await home();
    const result = await fetchRemoteList(base(h, async () => { throw Object.assign(new Error('Not found'), { code: 'ERR_NOT_FOUND' }); }));
    expect(result).toEqual({ data: null, source: 'none', warning: expect.stringContaining('does not publish it yet') });
  });

  it('treats an unusable response as a failure and does not cache it', async () => {
    const h = await home();
    const result = await fetchRemoteList(base(h, async () => ({ nope: true })));
    expect(result.data).toBeNull();
    expect(result.warning).toContain('bad shape');
    await expect(readFile(cachePath(h, 'thing'), 'utf-8')).rejects.toThrow();
  });

  it('ignores a corrupt or wrongly shaped cache file', async () => {
    const h = await home();
    await mkdir(dirname(cachePath(h, 'thing')), { recursive: true });
    for (const text of ['{ not json', JSON.stringify({ fetchedAt: 'x', data: {} }), JSON.stringify({ fetchedAt: Date.now(), data: { wrong: 1 } })]) {
      await writeFile(cachePath(h, 'thing'), text);
      const fetch = vi.fn().mockResolvedValue({ list: ['fresh'] });
      const result = await fetchRemoteList(base(h, fetch));
      expect(result).toEqual({ data: ['fresh'], source: 'network' });
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });

  it('a cache stamped in the future is not trusted as fresh', async () => {
    const h = await home();
    await fetchRemoteList(base(h, async () => ({ list: ['old'] }), { now: 10 * REMOTE_TTL_MS }));
    const fetch = vi.fn().mockResolvedValue({ list: ['new'] });
    const result = await fetchRemoteList(base(h, fetch, { now: 0 }));
    expect(result.data).toEqual(['new']);
  });

  it('offline never calls fetch', async () => {
    const h = await home();
    const fetch = vi.fn();
    const none = await fetchRemoteList(base(h, fetch, { offline: true }));
    expect(none).toMatchObject({ data: null, source: 'none' });
    expect(none.warning).toContain('Offline');

    await fetchRemoteList(base(h, async () => ({ list: ['x'] }), { now: 0 }));
    const stale = await fetchRemoteList(base(h, fetch, { offline: true, now: REMOTE_TTL_MS * 3 }));
    expect(stale).toMatchObject({ data: ['x'], source: 'stale-cache' });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('parseRevocations', () => {
  it('reads the documented shape', () => {
    const list = parseRevocations({
      revocations: [
        { owner: 'a', repo: 'b', slug: 'c', commits: ['abc1234'], reason: 'fake', revoked_at: '2026-11-20T00:00:00Z' },
        { owner: 'a', repo: 'b', slug: 'd', commits: 'all', reason: 'gone', revoked_at: '2026-11-21T00:00:00Z' },
      ],
      signature: 'sig',
    });
    expect(list.revocations).toHaveLength(2);
    expect(list.signature).toBe('sig');
    expect(list.dropped).toBe(0);
  });

  it('a null or missing signature is null, and bad entries are counted and dropped', () => {
    const list = parseRevocations({
      revocations: [
        { owner: 'a', repo: 'b', slug: 'c', commits: 'all' },
        { owner: 'a', repo: 'b', slug: 'c', commits: 'some' },
        { owner: 'a', repo: 'b', slug: 'c', commits: [1] },
        { owner: 'a', repo: '', slug: 'c', commits: 'all' },
        null,
      ],
      signature: null,
    });
    expect(list.signature).toBeNull();
    expect(list.revocations).toHaveLength(1);
    expect(list.revocations[0]).toMatchObject({ reason: '', revoked_at: '' });
    expect(list.dropped).toBe(4);
  });

  it('throws when the top level is wrong', () => {
    expect(() => parseRevocations({})).toThrow();
    expect(() => parseRevocations(null)).toThrow();
    expect(() => parseRevocations([])).toThrow();
  });
});

describe('matchRevocation', () => {
  const list: RevocationList = {
    signature: null,
    dropped: 0,
    revocations: [
      { owner: 'Octo', repo: 'Repo', slug: 'all-bad', commits: 'all', reason: 'whole skill', revoked_at: '' },
      { owner: 'octo', repo: 'repo', slug: 'one-bad', commits: ['deadbeefcafe1234', '1234567'], reason: 'two commits', revoked_at: '' },
    ],
  };
  const id = (slug: string, commit: string | null) => ({ owner: 'octo', repo: 'repo', slug, commit });

  it('matches "all" for any commit and ignores letter case in names', () => {
    expect(matchRevocation(list, id('all-bad', 'whatever'))?.reason).toBe('whole skill');
    expect(matchRevocation(list, id('ALL-BAD', null))?.reason).toBe('whole skill');
  });

  it('matches a listed commit, including a short SHA of 7 or more characters', () => {
    expect(matchRevocation(list, id('one-bad', 'deadbeefcafe1234'))).not.toBeNull();
    expect(matchRevocation(list, id('one-bad', 'deadbee'))).not.toBeNull();
    expect(matchRevocation(list, id('one-bad', '1234567890abcdef'))).not.toBeNull();
    expect(matchRevocation(list, id('one-bad', 'DEADBEEFCAFE1234'))).not.toBeNull();
  });

  it('does not match other commits, short prefixes or other skills', () => {
    expect(matchRevocation(list, id('one-bad', 'cafebabe0000'))).toBeNull();
    expect(matchRevocation(list, id('one-bad', 'dead'))).toBeNull();
    expect(matchRevocation(list, id('fine', 'deadbeefcafe1234'))).toBeNull();
    expect(matchRevocation(list, { owner: 'other', repo: 'repo', slug: 'all-bad', commit: null })).toBeNull();
    expect(matchRevocation(list, { owner: 'octo', repo: 'other', slug: 'all-bad', commit: null })).toBeNull();
  });

  it('treats an unknown commit as revoked when the revocation is commit-specific', () => {
    expect(matchRevocation(list, id('one-bad', null))).not.toBeNull();
  });
});
