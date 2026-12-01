# Changelog

## 1.5.0-rc.1

This release candidate brings the public source up to what ships. Changes since 1.4.0-rc.3:

### Install into any coding agent
- `ayclaude add owner/repo@skill -a cursor codex` installs one skill into several agents. 79 agents are supported, with the same ids skills.sh uses. See [docs/AGENTS.md](./docs/AGENTS.md).
- `--all-agents` installs into every supported agent. In a terminal with no flag, the CLI asks which detected agents to use. In scripts and CI the default stays Claude Code.
- With several agents, one verified copy goes to `.agents/skills/<name>` and the other agent folders link to it. Where a link is not possible (Windows, restricted filesystems) the CLI copies instead.
- `ayclaude agents` lists the agents found on your machine and their skills folders. `--all` lists every supported id. `--json` prints it for scripts.
- `ayclaude use owner/repo@skill` prints the audited SKILL.md and installs nothing.
- The CLI is also available under the name `ayclaude`, next to `ayc` and `ay-claude`.

### Lockfile
- Remote installs write `ayc-lock.json` (`~/.ayc/lock.json` with `--global`): owner, repo, skill, audited commit, snapshot SHA-256, manifest signature and agents.
- `ayclaude install` installs what the lockfile says. `--frozen` installs exactly the lockfile and fails on any commit or hash mismatch.
- `ayclaude import skills-lock.json` maps a skills.sh lockfile to audited skills and lists the ones we do not have.

### Security
- Signed manifest: the CLI refuses to install anything the signed release manifest does not cover. The signature is checked against keys built into the CLI before any file is written.
- Every folder written is checked against the snapshot SHA-256, before it replaces anything, in every agent. Uninstall and rollback cover all the folders.
- Only skills with an audited snapshot can be installed. The CLI prints the commit it installed.
- New `ayclaude audit` checks every skill you have, whichever tool installed it, in every agent. It looks for known-bad files by content (Windows, Linux and macOS binaries, an executable next to `libcurl.dll`, script and library files, hidden control characters in SKILL.md), edits since install, and revoked skills. It exits 1 when something is flagged (`--no-fail` to always exit 0, `--offline` to skip the network, `--json` for scripts).
- Revocation lists are checked for a signature. A list without a valid signature is refused when the CLI has keys to check it with.
- New `ayclaude restore <skill>` puts back the locked snapshot of a skill that changed on disk.
- New `ayclaude lint <path>` checks your own SKILL.md offline before you share it.
- Dependencies of the CLI are pinned to exact versions.

### Packs
- `ayclaude add https://www.ayclaude.com/p/<id>` installs a pack: a list of skills, each pinned to one audited commit. If any skill in the pack was revoked, hidden or replaced, the CLI installs nothing and says which.

### Install counts (telemetry)
- After a successful `add`, the CLI reports the install so leaderboards can count it. It sends the skill (owner, repo, name), its commit, the agent ids and the CLI version. It never sends file paths, host names, user names or account ids.
- The first time, the CLI prints a notice and sends nothing for that install.
- Turn it off with `ayclaude config set telemetry off`, `DO_NOT_TRACK=1` or `AYC_TELEMETRY=0`. It is always off in CI.

### Publishing and sign-in
- `ayclaude login` uses a device flow: the CLI shows a code and opens the sign-in page.
- `ayclaude push` publishes the skills in the current GitHub repository. The server audits the exact commit on GitHub, and a skill that passes waits for approval.
- `ayclaude init my-skill` creates a new skill folder. With no name it sets up the CLI folders as before.

### Other
- The `discover` and `find` commands search AY Claude and, with `--source skills.sh` or `--source all`, skills.sh.
- The old hyphenated domain and its support email were removed from the package and docs. Support is through GitHub issues.

## 1.4.0-rc.3

Release candidate. Discovery across catalogs and the first audited CLI releases.

## 1.3.0

See [RELEASE_NOTES_v1.3.0.md](./RELEASE_NOTES_v1.3.0.md).

## 1.2.0

See [RELEASE_NOTES_v1.2.0.md](./RELEASE_NOTES_v1.2.0.md).

## 1.1.0

See [RELEASE_NOTES_v1.1.0.md](./RELEASE_NOTES_v1.1.0.md).
