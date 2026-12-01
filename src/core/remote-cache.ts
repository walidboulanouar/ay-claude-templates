import { existsSync } from 'fs';
import { mkdir, readFile, rename, writeFile } from 'fs/promises';
import { join } from 'path';

/** Remote lists (revocations, IOC rules) are reused for one hour. */
export const REMOTE_TTL_MS = 60 * 60 * 1000;

export type RemoteSource = 'network' | 'cache' | 'stale-cache' | 'none';

export interface RemoteResult<T> {
  data: T | null;
  source: RemoteSource;
  /** Set when the list could not be fetched fresh. The audit continues without crashing. */
  warning?: string;
}

export interface RemoteFetchOptions<T> {
  /** Cache file name without extension. */
  name: string;
  /** Home folder. The cache lives in `<home>/.ayc/cache/`. */
  home: string;
  /** Label used in warnings, for example "revocation list". */
  label: string;
  fetch: () => Promise<unknown>;
  /** Turn the raw response into the typed value. Throw when it is unusable. */
  parse: (raw: unknown) => T;
  ttlMs?: number;
  /** Clock override for tests. */
  now?: number;
  /** Never touch the network. Use the cache when there is one. */
  offline?: boolean;
}

interface CacheFile {
  fetchedAt: number;
  data: unknown;
}

export function cachePath(home: string, name: string): string {
  return join(home, '.ayc', 'cache', `${name}.json`);
}

async function readCache(path: string): Promise<CacheFile | null> {
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(await readFile(path, 'utf-8')) as Partial<CacheFile> | null;
    if (!parsed || typeof parsed.fetchedAt !== 'number' || !('data' in parsed)) return null;
    return { fetchedAt: parsed.fetchedAt, data: parsed.data };
  } catch {
    return null;
  }
}

async function writeCache(path: string, file: CacheFile): Promise<void> {
  try {
    await mkdir(join(path, '..'), { recursive: true });
    const tmp = `${path}.tmp-${process.pid}`;
    await writeFile(tmp, JSON.stringify(file), 'utf-8');
    await rename(tmp, path);
  } catch {
    // A cache that cannot be written only costs one extra request next time.
  }
}

function describe(error: unknown): string {
  const code = (error as { code?: string } | null)?.code;
  if (code === 'ERR_NOT_FOUND') return 'the API does not publish it yet';
  return error instanceof Error ? error.message : String(error);
}

/**
 * Fetch a remote list with a one hour cache.
 *
 * - A fresh cache is used without a request.
 * - A failed or unusable response falls back to an older cache, then to nothing.
 *   Either way the result carries a warning and nothing throws.
 */
export async function fetchRemoteList<T>(options: RemoteFetchOptions<T>): Promise<RemoteResult<T>> {
  const ttl = options.ttlMs ?? REMOTE_TTL_MS;
  const now = options.now ?? Date.now();
  const path = cachePath(options.home, options.name);

  const cached = await readCache(path);
  let cachedValue: T | null = null;
  if (cached) {
    try {
      cachedValue = options.parse(cached.data);
    } catch {
      cachedValue = null;
    }
  }

  const fresh = cached !== null && cachedValue !== null && cached.fetchedAt <= now && now - cached.fetchedAt < ttl;
  if (fresh) return { data: cachedValue, source: 'cache' };

  if (options.offline) {
    if (cachedValue !== null) {
      return { data: cachedValue, source: 'stale-cache', warning: `Offline: using the saved ${options.label}.` };
    }
    return { data: null, source: 'none', warning: `Offline: the ${options.label} was not checked.` };
  }

  try {
    const raw = await options.fetch();
    const data = options.parse(raw);
    await writeCache(path, { fetchedAt: now, data: raw });
    return { data, source: 'network' };
  } catch (error) {
    const why = describe(error);
    if (cachedValue !== null) {
      return {
        data: cachedValue,
        source: 'stale-cache',
        warning: `Could not refresh the ${options.label} (${why}). Using the saved copy.`,
      };
    }
    return { data: null, source: 'none', warning: `Could not fetch the ${options.label} (${why}). That check was skipped.` };
  }
}
