import { readFileSync } from 'fs';

/**
 * The public keys this CLI trusts to sign the release manifest and the
 * revocation list.
 *
 * Rotation: add the new key to the list in a CLI release, switch the server to
 * the new private key after that release is out, and remove the old key in a
 * later release. Every key in the list is accepted; a signature names its key by
 * `key_id`.
 *
 * Add a key with `node dist/scripts/manifest-keygen.js <dir>` in
 * services/market-api: it prints the line to paste here. The private key stays
 * on the server and never comes near this repository.
 */
export interface TrustedKey {
  /** Matches `key_id` in the manifest entry and in the revocation list. */
  id: string;
  /** SPKI PEM of an Ed25519 public key. */
  publicKey: string;
}

export const EMBEDDED_MANIFEST_KEYS: TrustedKey[] = [
  {
    // Production key made on the server on 2026-12-02. The private half is root-only on that server.
    id: 'a623b5c6ac31eff6',
    publicKey: `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAL9eZtG5cksU3LdmLzIFNIEzqwu4wqWpm9VWgMBjQF6M=
-----END PUBLIC KEY-----`,
  },
];

function parseKeyFile(text: string): TrustedKey[] {
  const parsed = JSON.parse(text) as unknown;
  if (!Array.isArray(parsed)) throw new Error('expected a list of { id, publicKey }');
  return parsed.map((k) => {
    const key = k as Partial<TrustedKey> | null;
    if (!key || typeof key.id !== 'string' || typeof key.publicKey !== 'string') {
      throw new Error('every key needs a string id and publicKey');
    }
    return { id: key.id, publicKey: key.publicKey };
  });
}

/**
 * The keys in force. Tests may replace the list with the file named by
 * AYC_TRUSTED_KEYS_FILE, but only when AYC_ALLOW_TEST_KEYS=1 is also set; without
 * that, the variable is ignored, so it cannot be used to make a real install
 * trust a different key by accident.
 */
export function getTrustedKeys(): TrustedKey[] {
  const file = process.env.AYC_TRUSTED_KEYS_FILE;
  if (file && process.env.AYC_ALLOW_TEST_KEYS === '1') {
    try {
      return parseKeyFile(readFileSync(file, 'utf-8'));
    } catch (error) {
      throw new Error(`AYC_TRUSTED_KEYS_FILE could not be read: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return EMBEDDED_MANIFEST_KEYS;
}
