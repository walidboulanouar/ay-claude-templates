/**
 * Throwaway Ed25519 key for tests, made once per test process.
 *
 * Importing this file makes the CLI trust that key: it writes the public key to
 * a temp file and sets AYC_TRUSTED_KEYS_FILE and AYC_ALLOW_TEST_KEYS=1, the same
 * switch the end to end script uses. The CLI ignores the file without the second
 * variable, and nothing here is a real key.
 */
import { generateKeyPairSync, sign } from 'crypto';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { canonicalJson } from '../core/manifest.js';

export const TEST_KEY_ID = 'test-key-1';

const pair = generateKeyPairSync('ed25519');
export const TEST_PUBLIC_KEY_PEM = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();

/** Base64 Ed25519 signature by the test key. */
export function signWithTestKey(data: string): string {
  return sign(null, Buffer.from(data, 'utf-8'), pair.privateKey).toString('base64');
}

/** A second key that the CLI does not trust. For "signed by someone else" tests. */
export function signWithUntrustedKey(data: string): string {
  const other = generateKeyPairSync('ed25519');
  return sign(null, Buffer.from(data, 'utf-8'), other.privateKey).toString('base64');
}

export function trustKeys(keys: Array<{ id: string; publicKey: string }>): string {
  const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'ayc-trusted-keys-'));
  const file = join(dir, 'keys.json');
  writeFileSync(file, JSON.stringify(keys));
  process.env.AYC_TRUSTED_KEYS_FILE = file;
  process.env.AYC_ALLOW_TEST_KEYS = '1';
  return file;
}

trustKeys([{ id: TEST_KEY_ID, publicKey: TEST_PUBLIC_KEY_PEM }]);

/** A revocation list body as the server serves it, signed by the test key. */
export function signedRevocationList(revocations: unknown[]): { revocations: unknown[]; signature: string; key_id: string } {
  return { revocations, signature: signWithTestKey(canonicalJson(revocations)), key_id: TEST_KEY_ID };
}
