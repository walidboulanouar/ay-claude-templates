# v1.1.0 — Snapshot Integrity Verification

## Security

- **SHA-256 snapshot verification (S09).** Every skill download is now
  verified against the byte-level SHA-256 the platform recorded when the
  snapshot was published to storage. On mismatch the install aborts with
  `ERR_INTEGRITY`, no files are written, and the CLI exits non-zero.
- Snapshots published before the integrity rollout (no SHA on record) still
  install, with a printed notice that SHA verification was skipped.
- Failed installs now always set a non-zero exit code, and partially
  extracted files are cleaned up automatically.

## Upgrade

```bash
npm install -g @ay-claude/cli@1.1.0
```
