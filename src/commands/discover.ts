import { getApiUrl } from '../core/config.js';
import { CLIError } from '../utils/errors.js';

type Catalog = 'ay' | 'skills.sh';
interface Match {
  name: string;
  url: string;
  downloads?: number | null;
  installs?: number | null;
  audit?: 'audited' | 'not audited' | 'unknown';
  installable?: boolean;
  /** Reference for `ayclaude add`, set only for installable results. */
  add?: string;
}
function metric(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

async function lookup(source: Catalog, query: string, limit: number) {
  const url = source === 'ay'
    ? new URL('/api/skills/search', await getApiUrl())
    : new URL('https://skills.sh/api/search');
  url.searchParams.set('q', query);
  url.searchParams.set('limit', String(limit));
  const response = await fetch(url, { signal: AbortSignal.timeout(10000), headers: { Accept: 'application/json' } });
  if (!response.ok) throw Error('HTTP ' + response.status);
  const data = await response.json();
  const key = source === 'ay' ? 'items' : 'skills';
  if (!data || typeof data !== 'object') throw Error('Unexpected catalog response');
  const items = (data as Record<string, unknown>)[key];
  if (!Array.isArray(items)) throw Error('Unexpected catalog response');
  return items.slice(0, limit).map((item): Match => {
    if (!item || typeof item.name !== 'string') throw Error('Invalid skill entry');
    if (source === 'ay') {
      if (typeof item.slug !== 'string' || !item.slug) throw Error('Missing skill slug');
      const audit = item.audit_status === 'audited' ? 'audited' : item.audit_status === 'not_audited' ? 'not audited' : 'unknown';
      const installable = item.installable === true && audit === 'audited';
      return { name: item.name, url: 'https://www.ayclaude.com/skills/' + encodeURIComponent(item.slug),
        downloads: metric(item.downloads), audit, installable, ...(installable && /^[\w.-]+(\/[\w.-]+)*$/.test(item.slug) && { add: item.slug }) };
    }
    if (typeof item.id !== 'string' || !item.id.split('/').every((part: string) => /^[\w.-]+$/.test(part) && part !== '.' && part !== '..')) throw Error('Invalid skill ID');
    return { name: item.name, url: 'https://skills.sh/' + item.id, installs: metric(item.installs) };
  });
}

export async function discoverCommand(query: string, options: {source: string; limit: string; json?: boolean}) {
  const limit = Number(options.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 || query.trim().length < 2)
    throw new CLIError('Use a query of at least two characters and a limit between 1 and 100.', 'ERR_USAGE', 1);
  if (!['ay','skills.sh','all'].includes(options.source))
    throw new CLIError('Choose ay, skills.sh or all.', 'ERR_USAGE', 1);
  const sources: Catalog[] = options.source === 'all' ? ['ay', 'skills.sh'] : [options.source as Catalog];
  const catalogs = await Promise.all(sources.map(async source => {
    try { return { source, items: await lookup(source, query.trim(), limit), error: null }; }
    catch (e) { return { source, items: [], error: e instanceof Error ? e.message : 'Search failed' }; }
  }));
  if (options.json) console.log(JSON.stringify({query: query.trim(), catalogs}));
  else for (const catalog of catalogs) {
    console.log(catalog.source);
    if (catalog.error) console.error('  Search unavailable: %s', catalog.error);
    else if (!catalog.items.length) console.log('  No matches');
    for (const item of catalog.items) {
      const name = item.name.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');
      const activity = catalog.source === 'ay' ? (item.downloads ?? 'unknown') + ' downloads · ' + (item.audit === 'unknown' ? 'audit unknown' : item.audit) : (item.installs ?? 'unknown') + ' installs';
      console.log('  %s · %s\n    %s', name, activity, item.url);
      if (item.add) console.log('    ayclaude add %s', item.add);
    }
  }
  if (catalogs.every(c => c.error)) process.exitCode = 1;
}
