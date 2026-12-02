import { existsSync } from 'fs';
import { readFile, stat } from 'fs/promises';
import { basename, dirname, join, resolve, sep } from 'path';
import { scanSkillDir, type RemoteIocRule } from './ioc-rules.js';

export const NAME_MAX = 64;
export const DESCRIPTION_MAX = 1024;
const NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export type LintLevel = 'error' | 'warning';

export interface LintIssue {
  level: LintLevel;
  /** Stable id, for example `lint-name-missing` or an `ioc-*` rule id. */
  id: string;
  message: string;
  /** Path relative to the skill folder. */
  file?: string;
  line?: number;
}

export interface LintReport {
  /** Skill folder that was checked. */
  dir: string;
  issues: LintIssue[];
  errors: number;
  warnings: number;
  name: string | null;
  description: string | null;
}

// ---------------------------------------------------------------------------
// Frontmatter
// ---------------------------------------------------------------------------

export interface Frontmatter {
  fields: Record<string, string>;
  /** 1-based line where the body starts. */
  bodyStartLine: number;
}

function unquote(value: string): string {
  const v = value.trim();
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
    const inner = v.slice(1, -1);
    return v.startsWith('"') ? inner.replace(/\\"/g, '"').replace(/\\\\/g, '\\') : inner.replace(/''/g, "'");
  }
  // Drop a trailing comment on plain scalars.
  return v.replace(/\s+#.*$/, '');
}

/**
 * Read the YAML header of a SKILL.md. Handles the shapes skills use: plain and
 * quoted scalars, folded and literal blocks (`>`, `|`), and plain values that
 * continue on indented lines. Returns null when there is no closed header.
 */
export function parseFrontmatter(text: string): Frontmatter | null {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  if (lines[0]?.trim() !== '---') return null;
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---');
  if (end === -1) return null;

  const fields: Record<string, string> = {};
  let i = 1;
  while (i < end) {
    const line = lines[i];
    const match = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!match || /^\s/.test(line)) {
      i += 1;
      continue;
    }
    const key = match[1];
    const rest = match[2].trim();
    i += 1;

    const block: string[] = [];
    while (i < end && (lines[i].trim() === '' || /^\s+/.test(lines[i]))) {
      block.push(lines[i].trim());
      i += 1;
    }
    while (block.length > 0 && block[block.length - 1] === '') block.pop();

    if (/^[>|][+-]?$/.test(rest)) {
      fields[key] = rest.startsWith('|') ? block.join('\n') : block.join(' ').replace(/\s+/g, ' ').trim();
    } else if (rest === '' && block.length > 0) {
      fields[key] = block.join(' ').replace(/\s+/g, ' ').trim();
    } else if (block.length > 0 && !/^["']/.test(rest)) {
      fields[key] = [unquote(rest), ...block.filter(Boolean)].join(' ');
    } else {
      fields[key] = unquote(rest);
    }
  }
  return { fields, bodyStartLine: end + 2 };
}

// ---------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------

export interface RelativeLink {
  target: string;
  line: number;
}

function stripCode(line: string): string {
  return line.replace(/`[^`]*`/g, (m) => ' '.repeat(m.length));
}

/**
 * Relative link targets in markdown: `[text](path)`, `![alt](path)` and
 * `[ref]: path`. Fenced code, inline code, URLs, anchors and absolute paths
 * are skipped.
 */
export function extractRelativeLinks(markdown: string, firstLine = 1): RelativeLink[] {
  const out: RelativeLink[] = [];
  const lines = markdown.split(/\r?\n/);
  let fence: string | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const fenceMatch = /^\s*(```+|~~~+)/.exec(raw);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (fence === null) fence = marker;
      else if (fence === marker) fence = null;
      continue;
    }
    if (fence !== null) continue;

    const line = stripCode(raw);
    const targets: string[] = [];
    for (const m of line.matchAll(/!?\[[^\]]*\]\(\s*(<[^>]*>|[^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g)) targets.push(m[1]);
    const ref = /^\s{0,3}\[[^\]]+\]:\s*(<[^>]*>|\S+)/.exec(line);
    if (ref) targets.push(ref[1]);

    for (let target of targets) {
      if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1);
      target = target.trim();
      if (!target || target.startsWith('#') || target.startsWith('/') || target.startsWith('~')) continue;
      if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue; // http:, https:, mailto:, data: ...
      const clean = target.split('#')[0].split('?')[0];
      if (!clean) continue;
      out.push({ target: clean, line: firstLine + i });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Lint
// ---------------------------------------------------------------------------

export interface LintOptions {
  remoteRules?: readonly RemoteIocRule[];
}

/** Accepts a SKILL.md file or the folder that holds it. */
export async function resolveSkillTarget(input: string): Promise<{ dir: string; file: string }> {
  const abs = resolve(input);
  let info;
  try {
    info = await stat(abs);
  } catch {
    return { dir: abs, file: join(abs, 'SKILL.md') };
  }
  if (info.isDirectory()) return { dir: abs, file: join(abs, 'SKILL.md') };
  return { dir: dirname(abs), file: abs };
}

function decode(target: string): string {
  try {
    return decodeURIComponent(target);
  } catch {
    return target;
  }
}

export async function lintSkill(input: string, options: LintOptions = {}): Promise<LintReport> {
  const { dir, file } = await resolveSkillTarget(input);
  const issues: LintIssue[] = [];
  const add = (level: LintLevel, id: string, message: string, extra: Partial<LintIssue> = {}) =>
    issues.push({ level, id, message, ...extra });

  let name: string | null = null;
  let description: string | null = null;

  if (!existsSync(dir)) {
    add('error', 'lint-not-found', `Folder not found: ${dir}`);
    return { dir, issues, errors: 1, warnings: 0, name, description };
  }

  if (!existsSync(file)) {
    add('error', 'lint-no-skill-md', `No SKILL.md in ${dir}. Every skill folder needs one.`);
  } else {
    const fileLabel = basename(file);
    const text = await readFile(file, 'utf-8');
    const front = parseFrontmatter(text);

    if (!front) {
      add('error', 'lint-no-frontmatter', 'SKILL.md must start with a --- header that holds name and description, closed by a second ---.', { file: fileLabel, line: 1 });
    } else {
      name = front.fields.name?.trim() || null;
      description = front.fields.description?.trim() || null;

      if (!name) {
        add('error', 'lint-name-missing', 'The header has no name.', { file: fileLabel });
      } else {
        if (name.length > NAME_MAX) {
          add('error', 'lint-name-length', `name is ${name.length} characters. The limit is ${NAME_MAX}.`, { file: fileLabel });
        }
        if (!NAME_PATTERN.test(name)) {
          add('error', 'lint-name-format', `name "${name}" must use lowercase letters, numbers and single hyphens only.`, { file: fileLabel });
        }
        const folder = basename(dir);
        if (name !== folder) {
          add('error', 'lint-name-folder', `name "${name}" does not match the folder name "${folder}".`, { file: fileLabel });
        }
      }

      if (!description) {
        add('error', 'lint-description-missing', 'The header has no description. Agents use it to decide when to load the skill.', { file: fileLabel });
      } else if (description.length > DESCRIPTION_MAX) {
        add('error', 'lint-description-length', `description is ${description.length} characters. The limit is ${DESCRIPTION_MAX}.`, { file: fileLabel });
      }
    }

    // Links are checked in the body only, so header values are never read as links.
    const bodyStart = front ? front.bodyStartLine : 1;
    const body = text.replace(/^﻿/, '').split(/\r?\n/).slice(bodyStart - 1).join('\n');
    const root = resolve(dir);
    for (const link of extractRelativeLinks(body, bodyStart)) {
      const path = resolve(root, decode(link.target));
      if (path !== root && !path.startsWith(root + sep)) {
        add('warning', 'lint-link-outside', `Link "${link.target}" points outside the skill folder. It will not exist after install.`, { file: fileLabel, line: link.line });
      } else if (!existsSync(path)) {
        add('error', 'lint-link-broken', `Link "${link.target}" does not exist.`, { file: fileLabel, line: link.line });
      }
    }
    // Hidden characters are reported by the IOC scan below (ioc-hidden-unicode).
  }

  const scan = await scanSkillDir(dir, { remoteRules: options.remoteRules });
  for (const finding of scan.findings) {
    add('error', finding.ruleId, finding.detail ? `${finding.reason} (${finding.detail})` : finding.reason, { file: finding.file });
  }
  if (scan.truncated) {
    add('warning', 'lint-truncated', `The folder has more than ${scan.filesScanned} files. Only the first ${scan.filesScanned} were checked.`);
  }

  const errors = issues.filter((i) => i.level === 'error').length;
  return { dir, issues, errors, warnings: issues.length - errors, name, description };
}
