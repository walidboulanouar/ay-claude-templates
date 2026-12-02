import { format } from 'node:util';
import { afterEach, expect, it, vi } from 'vitest';
import { discoverCommand } from '../commands/discover.js';

const originalExitCode = process.exitCode;
afterEach(() => {
  process.exitCode = originalExitCode;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
it('keeps default queries within AY and emits valid empty JSON', async () => {
  const fetcher = vi.fn().mockResolvedValue(new Response('{"items":[]}'));
  vi.stubGlobal('fetch', fetcher);
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  await discoverCommand('postgres', { source: 'ay', limit: '1', json: true });
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(String(fetcher.mock.calls[0][0])).toContain('/api/skills/search');
  expect(JSON.parse(log.mock.calls[0][0]).catalogs).toEqual([{source:'ay',items:[],error:null}]);
});
it('preserves available results when the other provider is rate limited', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: URL) => url.hostname === 'skills.sh'
    ? new Response('{"skills":[{"id":"org/repo/one","name":"One","installs":12}]}')
    : new Response(null, {status:429})));
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  await discoverCommand('postgres', {source:'all',limit:'2',json:true});
  const [ay, external] = JSON.parse(log.mock.calls[0][0]).catalogs;
  expect(ay.error).toBe('HTTP 429');
  expect(external.items[0]).toEqual({name:'One',url:'https://skills.sh/org/repo/one',installs:12});
});
it('shows audited or not audited and suggests add only for installable results', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({items:[
    {name:'Good',slug:'acme/skills/good',downloads:3,audit_status:'audited',installable:true},
    {name:'Listed',slug:'acme/skills/listed',downloads:2,audit_status:'not_audited',installable:false},
    {name:'Old',slug:'acme/skills/old',downloads:1}
  ]}))));
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  await discoverCommand('skills', {source:'ay',limit:'5'});
  const lines = log.mock.calls.map(call => format(...(call as [string, ...unknown[]]))).join('\n');
  expect(lines).toContain('Good · 3 downloads · audited');
  expect(lines).toContain('Listed · 2 downloads · not audited');
  expect(lines).toContain('Old · 1 downloads · audit unknown');
  expect(lines).toContain('ayclaude add acme/skills/good');
  expect(lines).not.toContain('ayclaude add acme/skills/listed');
  expect(lines).not.toContain('ayclaude add acme/skills/old');
});
