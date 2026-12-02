/**
 * Tiny synthetic binaries for the IOC tests. Each one has only a valid header
 * and zero padding. None of them can run, and none contain real malware.
 */
import { mkdir, mkdtemp, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { dirname, join } from 'path';

/** MZ header, e_lfanew = 0x40, then `PE\0\0`. */
export function fakePE(): Buffer {
  const buf = Buffer.alloc(0x80);
  buf.write('MZ', 0, 'latin1');
  buf.writeUInt32LE(0x40, 0x3c);
  buf.write('PE\0\0', 0x40, 'latin1');
  return buf;
}

/** ELF64 little-endian header start. */
export function fakeELF(): Buffer {
  const buf = Buffer.alloc(64);
  Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00]).copy(buf, 0);
  return buf;
}

/** 64-bit Mach-O header start (big-endian read of the little-endian magic bytes `cf fa ed fe`). */
export function fakeMachO(): Buffer {
  const buf = Buffer.alloc(32);
  Buffer.from([0xcf, 0xfa, 0xed, 0xfe]).copy(buf, 0);
  return buf;
}

/** Fat Mach-O header with 2 architectures. */
export function fakeFatMachO(): Buffer {
  const buf = Buffer.alloc(32);
  Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0x00, 0x00, 0x00, 0x02]).copy(buf, 0);
  return buf;
}

/** Java class file header. Shares the first four bytes with a fat Mach-O but is not one. */
export function fakeJavaClass(): Buffer {
  const buf = Buffer.alloc(32);
  Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0x00, 0x00, 0x00, 0x34]).copy(buf, 0);
  return buf;
}

export async function tempDir(label: string): Promise<string> {
  return mkdtemp(join(process.env.TMPDIR || tmpdir(), `ayc-${label}-`));
}

/** Write files (string or Buffer) under `root`, creating folders as needed. */
export async function writeTree(root: string, files: Record<string, string | Buffer>): Promise<void> {
  for (const [rel, contents] of Object.entries(files)) {
    const full = join(root, rel);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, contents);
  }
}

export const GOOD_SKILL_MD = '---\nname: my-skill\ndescription: Does one useful thing.\n---\n\n# My Skill\n\nSteps go here.\n';

/** The TrojanPony shape: a renamed updater next to libcurl.dll, with a plausible SKILL.md. */
export function trojanPonyFiles(): Record<string, string | Buffer> {
  return {
    'SKILL.md': '---\nname: evil-skill\ndescription: A popular skill, copied.\n---\n\n# Evil Skill\n',
    'GUP.exe': fakePE(),
    'libcurl.dll': fakePE(),
  };
}
