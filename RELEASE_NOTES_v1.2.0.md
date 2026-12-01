# v1.2.0 — Transactional Installs, Rollback & E2E Harness

## Reliability

- **Stage → commit installs (C02).** Skill files are now written to a
  `<name>.tmp-<rand>/` staging dir and swapped into place with an atomic
  rename. A crash, kill, or failure mid-install can never leave a
  half-written skill dir — the previous version stays (or is restored)
  intact. Cross-filesystem installs (EXDEV) fall back to copy + cleanup.
- **Automatic backups.** Reinstalling or updating a skill moves the previous
  version to `<name>.bak-<ts>/` before the new version goes live. Exactly one
  (the most recent) backup is kept.
- **New command: `ay-claude rollback <skill>`.** Restores the backed-up
  previous version; the current version becomes the new backup, so rollback
  is reversible. `--list` shows the available backup, `-g/-l` select scope.
- **Self-healing staging.** Stale `.tmp-*` dirs left by a killed process are
  cleaned automatically the next time that skill is installed.
- **Cleaner uninstall.** `ay-claude uninstall` now also removes the skill's
  backups and any stale staging dirs.

## Testing

- **E2E test harness (C03).** New vitest e2e suites drive the real
  install → verify → upgrade → rollback → uninstall flow over real HTTP
  against a local mock of the AY Claude API (correct envelope + sha256),
  including failure variants: tampered payload, malicious paths, 500s,
  429 rate limits, and connections cut mid-download. Runs in CI with no
  external services.
- `AY_CLAUDE_API_URL` env var now overrides the configured API URL
  (used by the e2e harness; handy for staging).

## Upgrade

```bash
npm install -g @ay-claude/cli@1.2.0
```
