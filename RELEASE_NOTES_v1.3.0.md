# v1.3.0 — Dependency Auto-Install

## Features

- **Dependency auto-install (C01).** After a skill install commits, the CLI
  now detects ecosystem manifests inside the installed skill dir and offers
  to install its runtime dependencies:
  - `package.json` → npm (Node)
  - `requirements.txt` / `pyproject.toml` → pip (Python)
- **New command: `ay-claude deps <skill>`.** (Re)runs dependency detection
  and install for an already-installed skill — same core as the post-install
  flow. `-g/-l` select scope, `--yes` installs without prompting.
- **New install flag: `-y, --yes`.** Auto-accepts dependency prompts.
  The existing `--skip-dependencies` flag now actually skips the flow.

## Behavior

- **Prompts default to NO** (`Install Node deps via npm? (y/N)`), one per
  ecosystem. Skills without manifests install exactly as before — silently.
- **Never hangs, deterministic in CI.** When `CI` is set or stdin is not a
  TTY, no prompt is shown and dependencies are skipped (install later with
  `ay-claude deps <skill> --yes`).
- **Never global.** npm runs with `--prefix <skillDir>` (deps land in the
  skill's own `node_modules`); pip installs with
  `--target <skillDir>/.deps` — run the skill's Python scripts with
  `PYTHONPATH=<skillDir>/.deps`. Nothing touches system or user site-packages.
- **Lockfile-aware.** `npm ci` when `package-lock.json` exists, `npm install`
  otherwise. `requirements.txt` is preferred over `pyproject.toml` when both
  are present.
- **Deps are additive.** A dependency failure prints a warning plus the exact
  command for a manual retry — it never rolls back the already-committed
  skill install (C02 transactions untouched).

## Security

- **npm always runs with `--ignore-scripts`.** Lifecycle scripts are a known
  supply-chain malware vector, so they are disabled and the CLI says so in
  its output. Trade-off: packages needing a native build step (node-gyp etc.)
  may require manually rerunning the printed command without the flag —
  review the package first.
- Commands are executed via `spawn()` with an argv array — skill paths are
  never interpolated into a shell string.

## Upgrade

```bash
npm install -g @ay-claude/cli@1.3.0
```
