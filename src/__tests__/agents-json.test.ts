import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { AGENTS } from '../core/agents.js';

// The website's /for/:agentId pages read src/data/agents.json, which
// scripts/generate-agents-json.ts writes from the registry in core/agents.ts.
// This test fails when the two differ.

const here = dirname(fileURLToPath(import.meta.url));
const file = join(here, '..', '..', '..', '..', 'src', 'data', 'agents.json');

describe('src/data/agents.json matches the CLI agent registry', () => {
  const site = JSON.parse(readFileSync(file, 'utf-8')) as Array<{ id: string; name: string; projectDir: string; globalDir: string | null }>;

  it('lists the same agents in the same order, with the same folders', () => {
    expect(site).toEqual(AGENTS.map((a) => ({ id: a.id, name: a.name, projectDir: a.projectDir, globalDir: a.globalDir })));
  });

  it('is exactly what the generator writes', () => {
    const j = (value: string | null) => JSON.stringify(value);
    const expected = `[\n${AGENTS.map((a) => `  {"id": ${j(a.id)}, "name": ${j(a.name)}, "projectDir": ${j(a.projectDir)}, "globalDir": ${j(a.globalDir)}}`).join(',\n')}\n]\n`;
    expect(readFileSync(file, 'utf-8')).toBe(expected);
  });

  it('has unique ids', () => {
    expect(new Set(site.map((a) => a.id)).size).toBe(site.length);
  });
});
