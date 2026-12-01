import { afterEach, describe, expect, it } from 'vitest';
import {
  canonicalJson,
  checkRevocationSignature,
  manifestPayloadJson,
  parseManifestEntry,
  verifyDownloadAgainstManifest,
  verifyManifestSignature,
  type SignedManifestEntry,
} from '../core/manifest.js';
import { EMBEDDED_MANIFEST_KEYS, getTrustedKeys, type TrustedKey } from '../core/manifest-keys.js';
import { TEST_KEY_ID, signWithTestKey, signWithUntrustedKey, TEST_PUBLIC_KEY_PEM } from './manifest-fixtures.js';

// A fixed key and signature. The same vector is in services/market-api (manifest-signing.test.ts):
// if the server and the CLI ever disagree about the signed bytes, one of the two fails.
const VECTOR_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAxgqWuLYuT9VcTASiD7Dz637qPAiDNxn6GoTaw3D3pPk=
-----END PUBLIC KEY-----
`;
const VECTOR_PAYLOAD =
  '{"approved_at":"2026-12-01T10:00:00.000Z","commit":"' + 'a'.repeat(40) + '","license":"MIT","owner":"acme","repo":"tools","sha256":"' + 'b'.repeat(64) + '","slug":"fmt"}';
const VECTOR_SIGNATURE = 'pnijelBg/btsLWknKRlOGkMz0ZvnLB17WGhMWTgsmpbUWTNokKqXCZWWHUdJSOemVyhyzaSADcSxjBLnQGEDCA==';
const VECTOR_KEYS: TrustedKey[] = [{ id: 'vector', publicKey: VECTOR_PUBLIC_KEY }];

const vectorEntry = (): SignedManifestEntry => ({
  slug: 'fmt',
  repo: 'tools',
  owner: 'acme',
  sha256: 'b'.repeat(64),
  commit: 'a'.repeat(40),
  license: 'MIT',
  approved_at: '2026-12-01T10:00:00.000Z',
  key_id: 'vector',
  signature: VECTOR_SIGNATURE,
});

describe('canonical JSON', () => {
  it('sorts keys at every level and keeps array order', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, 1], c: null } })).toBe('{"a":{"c":null,"d":[3,1]},"b":1}');
  });

  it('builds the signed payload from the seven signed fields only', () => {
    expect(manifestPayloadJson({ ...vectorEntry(), signature: 'x', key_id: 'other' })).toBe(VECTOR_PAYLOAD);
  });

  it('writes a missing license as null', () => {
    expect(manifestPayloadJson({ ...vectorEntry(), license: null })).toContain('"license":null');
  });
});

describe('manifest signature', () => {
  it('verifies the known vector', () => {
    expect(() => verifyManifestSignature(vectorEntry(), VECTOR_KEYS)).not.toThrow();
  });

  it.each([
    ['owner', { owner: 'evil' }],
    ['repo', { repo: 'other' }],
    ['slug', { slug: 'other' }],
    ['commit', { commit: 'c'.repeat(40) }],
    ['sha256', { sha256: 'c'.repeat(64) }],
    ['license', { license: 'GPL-3.0' }],
    ['approved_at', { approved_at: '2026-12-02T10:00:00.000Z' }],
  ])('refuses an entry whose %s was changed', (_name, change) => {
    expect(() => verifyManifestSignature({ ...vectorEntry(), ...change }, VECTOR_KEYS)).toThrow(/signature does not verify/);
  });

  it('refuses a signature made by a key the CLI does not trust', () => {
    const entry = { ...vectorEntry(), signature: signWithUntrustedKey(VECTOR_PAYLOAD) };
    expect(() => verifyManifestSignature(entry, VECTOR_KEYS)).toThrow(/signature does not verify/);
  });

  it('refuses an unknown key id and an empty key list', () => {
    expect(() => verifyManifestSignature({ ...vectorEntry(), key_id: 'nobody' }, VECTOR_KEYS)).toThrow(/not trusted/);
    expect(() => verifyManifestSignature(vectorEntry(), [])).toThrow(/no trusted manifest keys/);
  });

  it('accepts any key in the list, so a key can be rotated', () => {
    const keys: TrustedKey[] = [{ id: 'old', publicKey: TEST_PUBLIC_KEY_PEM }, ...VECTOR_KEYS];
    expect(() => verifyManifestSignature(vectorEntry(), keys)).not.toThrow();
  });

  it('refuses garbage signatures without throwing anything but a CLIError', () => {
    for (const signature of ['', '!!!', 'AAAA']) {
      expect(() => verifyManifestSignature({ ...vectorEntry(), signature }, VECTOR_KEYS)).toThrow(/signature does not verify/);
    }
  });
});

describe('download against the manifest', () => {
  const facts = { owner: 'acme', repo: 'tools', slug: 'fmt', sha256: 'b'.repeat(64), commits: ['a'.repeat(40), 'A'.repeat(40)] };
  it('passes when signature, skill, commit and bytes all match', () => {
    expect(verifyDownloadAgainstManifest(vectorEntry(), facts, VECTOR_KEYS).sha256).toBe('b'.repeat(64));
  });

  it('says "not in the signed manifest" when there is no entry', () => {
    expect(() => verifyDownloadAgainstManifest(null, facts)).toThrow(/not in the signed manifest/);
  });

  it('refuses a signed entry for another skill, another commit or other bytes', () => {
    expect(() => verifyDownloadAgainstManifest(vectorEntry(), { ...facts, slug: 'other' }, VECTOR_KEYS)).toThrow(/not in the signed manifest/);
    expect(() => verifyDownloadAgainstManifest(vectorEntry(), { ...facts, commits: ['d'.repeat(40)] }, VECTOR_KEYS)).toThrow(/not in the signed manifest/);
    expect(() => verifyDownloadAgainstManifest(vectorEntry(), { ...facts, sha256: 'e'.repeat(64) }, VECTOR_KEYS)).toThrow(/do not match the signed manifest/);
  });
});

describe('parseManifestEntry', () => {
  it('reads the envelope form (commit) and the release list form (commit_sha)', () => {
    const base = { owner: 'a', repo: 'b', slug: 'c', sha256: 'x', approved_at: 't', key_id: 'k', signature: 's' };
    expect(parseManifestEntry({ ...base, commit: 'abc' })?.commit).toBe('abc');
    expect(parseManifestEntry({ ...base, commit_sha: 'def', license: 'MIT' })).toMatchObject({ commit: 'def', license: 'MIT' });
  });

  it('is null for anything unsigned or malformed', () => {
    expect(parseManifestEntry(null)).toBeNull();
    expect(parseManifestEntry({ owner: 'a', repo: 'b', slug: 'c', commit_sha: 'x', sha256: 'y' })).toBeNull();
    expect(parseManifestEntry({ owner: 'a', repo: 'b', slug: 'c', commit: 'x', sha256: 'y', approved_at: 't', key_id: 'k', signature: 's', license: 5 })).toBeNull();
  });
});

describe('revocation list signature', () => {
  const list = [{ owner: 'a', repo: 'b', slug: 'c', commits: 'all', reason: 'bad', revoked_at: '2026-12-01T00:00:00.000Z' }];

  it('verifies a signature over the canonical JSON of the list', () => {
    const signature = signWithTestKey(canonicalJson(list));
    expect(checkRevocationSignature(list, signature, TEST_KEY_ID)).toBe('verified');
  });

  it('is invalid when an entry was removed or changed, or the key id is missing', () => {
    const signature = signWithTestKey(canonicalJson(list));
    expect(checkRevocationSignature([], signature, TEST_KEY_ID)).toBe('invalid');
    expect(checkRevocationSignature([{ ...list[0], commits: ['abc1234'] }], signature, TEST_KEY_ID)).toBe('invalid');
    expect(checkRevocationSignature(list, signature, null)).toBe('invalid');
    expect(checkRevocationSignature(list, signWithUntrustedKey(canonicalJson(list)), TEST_KEY_ID)).toBe('invalid');
  });

  it('is unsigned when the server sent no signature', () => {
    expect(checkRevocationSignature(list, null, null)).toBe('unsigned');
  });
});

describe('trusted keys', () => {
  const saved = { file: process.env.AYC_TRUSTED_KEYS_FILE, allow: process.env.AYC_ALLOW_TEST_KEYS };
  afterEach(() => {
    if (saved.file === undefined) delete process.env.AYC_TRUSTED_KEYS_FILE;
    else process.env.AYC_TRUSTED_KEYS_FILE = saved.file;
    if (saved.allow === undefined) delete process.env.AYC_ALLOW_TEST_KEYS;
    else process.env.AYC_ALLOW_TEST_KEYS = saved.allow;
  });

  it('ignores AYC_TRUSTED_KEYS_FILE unless AYC_ALLOW_TEST_KEYS=1', () => {
    delete process.env.AYC_ALLOW_TEST_KEYS;
    expect(getTrustedKeys()).toBe(EMBEDDED_MANIFEST_KEYS);
    process.env.AYC_ALLOW_TEST_KEYS = '0';
    expect(getTrustedKeys()).toBe(EMBEDDED_MANIFEST_KEYS);
    process.env.AYC_ALLOW_TEST_KEYS = '1';
    expect(getTrustedKeys().map((k) => k.id)).toEqual([TEST_KEY_ID]);
  });

  it('fails clearly when the test key file is unusable', () => {
    process.env.AYC_ALLOW_TEST_KEYS = '1';
    process.env.AYC_TRUSTED_KEYS_FILE = '/nonexistent/keys.json';
    expect(() => getTrustedKeys()).toThrow(/AYC_TRUSTED_KEYS_FILE could not be read/);
  });
});
