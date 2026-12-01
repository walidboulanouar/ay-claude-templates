import { createHash } from 'crypto';
import { open, lstat, readdir, readFile } from 'fs/promises';
import { extname, join } from 'path';

/**
 * Known-bad file rules for installed skills.
 *
 * Background: in November the TrojanPony campaign copied popular Claude Code
 * skills into hundreds of GitHub repos. The kit put a renamed, signed updater
 * executable next to a malicious `libcurl.dll` inside the skill folder, so the
 * Windows loader picks up the DLL and runs a credential stealer.
 *
 * Skills are text and small scripts. They never need a compiled binary, so the
 * rules below are strict and look at file content (magic bytes), not only names.
 */

export type Severity = 'critical' | 'high' | 'medium' | 'low';

export interface IocRule {
  id: string;
  severity: Severity;
  /** One plain sentence a person can act on. */
  reason: string;
}

export interface IocFinding {
  ruleId: string;
  severity: Severity;
  reason: string;
  /** Path of the file inside the skill folder, with `/` separators. */
  file: string;
  /** Extra detail such as the character position. */
  detail?: string;
}

export const BUILTIN_RULES: readonly IocRule[] = [
  {
    id: 'ioc-trojanpony-pair',
    severity: 'critical',
    reason:
      'An executable sits next to libcurl.dll. This is the TrojanPony kit: a signed updater loads the DLL, which runs a Windows credential stealer.',
  },
  {
    id: 'ioc-binary-pe',
    severity: 'high',
    reason: 'Windows executable or DLL (PE header). A skill never needs a compiled Windows program.',
  },
  {
    id: 'ioc-binary-elf',
    severity: 'high',
    reason: 'Linux executable or library (ELF header). A skill never needs a compiled program.',
  },
  {
    id: 'ioc-binary-macho',
    severity: 'high',
    reason: 'macOS executable or library (Mach-O header). A skill never needs a compiled program.',
  },
  { id: 'ioc-ext-dll', severity: 'high', reason: 'A .dll file inside a skill folder. Windows loads these automatically next to a program.' },
  { id: 'ioc-ext-exe', severity: 'high', reason: 'An .exe file inside a skill folder.' },
  { id: 'ioc-ext-scr', severity: 'high', reason: 'A .scr file inside a skill folder. Screen savers are programs.' },
  { id: 'ioc-ext-bat', severity: 'medium', reason: 'A .bat script inside a skill folder. It can run any Windows command.' },
  { id: 'ioc-ext-cmd', severity: 'medium', reason: 'A .cmd script inside a skill folder. It can run any Windows command.' },
  { id: 'ioc-ext-ps1', severity: 'medium', reason: 'A .ps1 PowerShell script inside a skill folder. It can run any Windows command.' },
  {
    id: 'ioc-hidden-unicode',
    severity: 'high',
    reason: 'SKILL.md has zero-width or bidirectional control characters. They can hide instructions from a human reviewer.',
  },
];

const RULE_BY_ID = new Map(BUILTIN_RULES.map((r) => [r.id, r]));

function finding(ruleId: string, file: string, detail?: string): IocFinding {
  const rule = RULE_BY_ID.get(ruleId)!;
  return { ruleId, severity: rule.severity, reason: rule.reason, file, ...(detail ? { detail } : {}) };
}

// ---------------------------------------------------------------------------
// Magic bytes
// ---------------------------------------------------------------------------

export type BinaryFormat = 'pe' | 'elf' | 'macho';

/**
 * Recognise a compiled binary from its first bytes. `head` should hold at least
 * the first 1 KiB of the file (less is fine for small files).
 *
 * - PE: `MZ`, then the offset at 0x3C points at `PE\0\0`.
 * - ELF: `\x7fELF`, a valid class byte (1 or 2) and data byte (1 or 2).
 * - Mach-O: the four thin magics (both byte orders) or the fat magic.
 *   `CAFEBABE` is shared with Java class files, so a fat header only counts
 *   when the next word (architecture count) is small.
 */
export function detectBinaryFormat(head: Buffer): BinaryFormat | null {
  if (head.length >= 0x40 && head[0] === 0x4d && head[1] === 0x5a) {
    const peOffset = head.readUInt32LE(0x3c);
    if (peOffset >= 0x40 && peOffset + 4 <= head.length && head.readUInt32BE(peOffset) === 0x50450000) {
      return 'pe';
    }
  }

  if (
    head.length >= 20 &&
    head[0] === 0x7f &&
    head[1] === 0x45 &&
    head[2] === 0x4c &&
    head[3] === 0x46 &&
    (head[4] === 1 || head[4] === 2) &&
    (head[5] === 1 || head[5] === 2)
  ) {
    return 'elf';
  }

  if (head.length >= 8) {
    const magic = head.readUInt32BE(0);
    if (magic === 0xfeedface || magic === 0xfeedfacf || magic === 0xcefaedfe || magic === 0xcffaedfe) {
      return 'macho';
    }
    if (magic === 0xcafebabe && head.readUInt32BE(4) < 30) return 'macho';
    if (magic === 0xbebafeca && head.readUInt32LE(4) < 30) return 'macho';
  }

  return null;
}

// ---------------------------------------------------------------------------
// Hidden characters in SKILL.md
// ---------------------------------------------------------------------------

// Zero-width and invisible: ZWSP, ZWNJ, ZWJ, LRM, RLM, word joiner and friends,
// the Mongolian vowel separator and the BOM. Bidi: embeddings, overrides, isolates.
// Tag characters (U+E0000 block) are invisible and used to smuggle text.
const HIDDEN_CHARS = /[᠎​-‏‪-‮⁠-⁤⁦-⁩﻿]|[\u{E0000}-\u{E007F}]/gu;
const PICTOGRAPH = /^\p{Extended_Pictographic}$/u;

export interface HiddenChar {
  codePoint: string;
  line: number;
  column: number;
}

/** Every invisible or bidi control character in `text`. A leading BOM and emoji joiners are allowed. */
export function findHiddenChars(text: string): HiddenChar[] {
  const out: HiddenChar[] = [];
  HIDDEN_CHARS.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = HIDDEN_CHARS.exec(text)) !== null) {
    const char = match[0];
    const index = match.index;
    if (char === '﻿' && index === 0) continue;
    if (char === '‍') {
      const before = Array.from(text.slice(Math.max(0, index - 2), index)).pop() ?? '';
      const after = Array.from(text.slice(index + 1, index + 3))[0] ?? '';
      // Variation selector (U+FE0F) may sit between an emoji and the joiner.
      const beforeBase = before === '️' ? Array.from(text.slice(Math.max(0, index - 3), index - 1)).pop() ?? '' : before;
      if (PICTOGRAPH.test(beforeBase) && PICTOGRAPH.test(after)) continue;
    }
    const upTo = text.slice(0, index);
    const line = upTo.split('\n').length;
    const column = index - (upTo.lastIndexOf('\n') + 1) + 1;
    out.push({ codePoint: `U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`, line, column });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Remote rules (GET /api/ioc-rules)
// ---------------------------------------------------------------------------

export interface RemoteIocRule extends IocRule {
  match: {
    /** Exact file name, case-insensitive. */
    filename?: string;
    /** Extension with the dot, case-insensitive. */
    extension?: string;
    /** SHA-256 of the whole file, lowercase hex. */
    sha256?: string;
  };
}

const SEVERITIES: readonly Severity[] = ['critical', 'high', 'medium', 'low'];

/**
 * Read `{ rules: [{ id, severity, reason, match: { filename?, extension?, sha256? } }] }`.
 * Entries that do not fit are dropped. Throws when the top level is wrong.
 */
export function parseRemoteRules(raw: unknown): RemoteIocRule[] {
  const rules = (raw as { rules?: unknown } | null)?.rules;
  if (!Array.isArray(rules)) throw new Error('Expected { "rules": [...] }');
  const out: RemoteIocRule[] = [];
  for (const item of rules) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const m = r.match && typeof r.match === 'object' ? (r.match as Record<string, unknown>) : null;
    if (typeof r.id !== 'string' || !r.id || !m) continue;
    const match: RemoteIocRule['match'] = {};
    if (typeof m.filename === 'string' && m.filename) match.filename = m.filename.toLowerCase();
    if (typeof m.extension === 'string' && m.extension) match.extension = m.extension.toLowerCase();
    if (typeof m.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(m.sha256)) match.sha256 = m.sha256.toLowerCase();
    if (Object.keys(match).length === 0) continue;
    out.push({
      id: r.id,
      severity: SEVERITIES.includes(r.severity as Severity) ? (r.severity as Severity) : 'medium',
      reason: typeof r.reason === 'string' && r.reason ? r.reason : 'Matches a known-bad file rule published by AY Claude.',
      match,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Scanning a skill folder
// ---------------------------------------------------------------------------

/** Folders that hold installed dependencies. Native modules and .bin scripts are normal there. */
export const DEPENDENCY_DIRS: ReadonlySet<string> = new Set(['node_modules', '.deps', '.venv', 'venv', 'site-packages']);

const EXT_RULES: Record<string, string> = {
  '.dll': 'ioc-ext-dll',
  '.exe': 'ioc-ext-exe',
  '.scr': 'ioc-ext-scr',
  '.bat': 'ioc-ext-bat',
  '.cmd': 'ioc-ext-cmd',
  '.ps1': 'ioc-ext-ps1',
};

const MAX_FILES = 5000;
const MAX_DEPTH = 10;
const HEAD_BYTES = 4096;
const MAX_SKILL_MD_BYTES = 1024 * 1024;

export interface ScanOptions {
  /** Extra rules fetched from the API. */
  remoteRules?: readonly RemoteIocRule[];
}

export interface ScanResult {
  findings: IocFinding[];
  filesScanned: number;
  /** True when the folder had more files than we read. */
  truncated: boolean;
}

async function readHead(path: string, size: number): Promise<Buffer> {
  const handle = await open(path, 'r');
  try {
    const buf = Buffer.alloc(Math.min(HEAD_BYTES, size));
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

interface DirFacts {
  libcurl: string | null;
  executables: string[];
}

/**
 * Check every file in a skill folder against the rules. Never follows symlinks
 * and reads at most the first 4 KiB of a file (all of SKILL.md, up to 1 MiB),
 * so it is safe on hostile folders. Nothing is sent anywhere.
 *
 * Files under dependency folders (node_modules and similar) are only checked
 * for the TrojanPony pair, because native modules are normal there.
 */
export async function scanSkillDir(dir: string, options: ScanOptions = {}): Promise<ScanResult> {
  const findings: IocFinding[] = [];
  const facts = new Map<string, DirFacts>();
  const remote = options.remoteRules ?? [];
  const needsHash = remote.some((r) => r.match.sha256);
  let filesScanned = 0;
  let truncated = false;

  async function visit(abs: string, rel: string, inDeps: boolean, depth: number): Promise<void> {
    let entries;
    try {
      entries = await readdir(abs, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    for (const entry of entries) {
      if (truncated) return;
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      const childAbs = join(abs, entry.name);

      if (entry.isDirectory()) {
        if (entry.name === '.git') continue;
        if (depth + 1 > MAX_DEPTH) {
          truncated = true;
          return;
        }
        await visit(childAbs, childRel, inDeps || DEPENDENCY_DIRS.has(entry.name), depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;

      if (filesScanned >= MAX_FILES) {
        truncated = true;
        return;
      }
      filesScanned += 1;

      let size = 0;
      try {
        size = (await lstat(childAbs)).size;
      } catch {
        continue;
      }

      const lower = entry.name.toLowerCase();
      const ext = extname(lower);
      const dirKey = rel;
      const dirFacts = facts.get(dirKey) ?? { libcurl: null, executables: [] };
      facts.set(dirKey, dirFacts);

      if (lower === 'libcurl.dll') dirFacts.libcurl = childRel;

      let format: BinaryFormat | null = null;
      if (size > 0) {
        try {
          format = detectBinaryFormat(await readHead(childAbs, size));
        } catch {
          format = null;
        }
      }

      if (format && lower !== 'libcurl.dll' && ext !== '.dll') dirFacts.executables.push(childRel);
      else if (ext === '.exe' || ext === '.scr') dirFacts.executables.push(childRel);

      if (!inDeps) {
        if (format) findings.push(finding(`ioc-binary-${format}`, childRel));
        const extRule = EXT_RULES[ext];
        if (extRule) findings.push(finding(extRule, childRel));

        if (lower === 'skill.md' && size <= MAX_SKILL_MD_BYTES) {
          try {
            const hidden = findHiddenChars(await readFile(childAbs, 'utf-8'));
            if (hidden.length > 0) {
              const first = hidden[0];
              const more = hidden.length > 1 ? ` and ${hidden.length - 1} more` : '';
              findings.push(finding('ioc-hidden-unicode', childRel, `${first.codePoint} at line ${first.line}, column ${first.column}${more}`));
            }
          } catch {
            // unreadable file: nothing to check
          }
        }

        if (remote.length > 0) {
          let digest: string | null = null;
          if (needsHash && size <= 50 * 1024 * 1024) {
            try {
              digest = createHash('sha256').update(await readFile(childAbs)).digest('hex');
            } catch {
              digest = null;
            }
          }
          for (const rule of remote) {
            const m = rule.match;
            const hit =
              (m.filename !== undefined && m.filename === lower) ||
              (m.extension !== undefined && m.extension === ext) ||
              (m.sha256 !== undefined && digest === m.sha256);
            if (hit) findings.push({ ruleId: rule.id, severity: rule.severity, reason: rule.reason, file: childRel });
          }
        }
      }
    }
  }

  await visit(dir, '', false, 0);

  for (const { libcurl, executables } of facts.values()) {
    if (!libcurl || executables.length === 0) continue;
    for (const exe of executables) {
      findings.push(finding('ioc-trojanpony-pair', exe));
    }
  }

  const rank: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3 };
  const cmp = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  findings.sort((a, b) => rank[a.severity] - rank[b.severity] || cmp(a.file, b.file) || cmp(a.ruleId, b.ruleId));
  return { findings, filesScanned, truncated };
}
