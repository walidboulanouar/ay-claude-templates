# AY Claude CLI

[![npm version](https://img.shields.io/npm/v/@ay-claude/cli.svg)](https://www.npmjs.com/package/@ay-claude/cli)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Node.js](https://img.shields.io/badge/Node.js-18%2B-green.svg)](https://nodejs.org/)

Find, check, install and publish agent skills from the AY Claude registry. Every skill you install has passed an audit, is pinned to one commit, and is hash-checked before it touches your disk. It works with Claude Code and 78 other coding agents.

This repository is the source of the CLI you install from npm. Version 1.5.0-rc.1 is a release candidate. See the [changelog](./CHANGELOG.md).

## Install

```bash
npm install -g @ay-claude/cli
```

The command is available under three names. `ayclaude` is the main one, `ayc` and `ay-claude` are the same program.

```bash
ayclaude --version
```

You can also run it without installing: `npx @ay-claude/cli add owner/repo@skill`.

## Quick start

```bash
ayclaude find postgres                      # search the registry
ayclaude use owner/repo@skill               # read the audited SKILL.md first, install nothing
ayclaude add owner/repo@skill               # install for Claude Code (the default)
ayclaude add owner/repo@skill -a cursor codex   # install for other agents
ayclaude audit                              # check everything you have installed
```

## Supported agents

`--agent` accepts 79 agent ids, the same ones skills.sh uses. The full table, with each agent's skills folder, is in [docs/AGENTS.md](./docs/AGENTS.md). `ayclaude agents --all` prints the ids from the CLI.

- In a terminal with no flag, the CLI asks which detected agents to use (Claude Code is the default).
- In scripts and CI the default is Claude Code only.
- With several agents, one verified copy goes to `.agents/skills/<name>` (`~/.agents/skills/<name>` with `--global`) and the other agent folders link to it. Where a link is not possible (Windows, restricted filesystems) the CLI copies instead.
- Every folder written is checked against the snapshot hash. Uninstall and rollback cover all of them.

## Commands

Every command with one example. Run `ayclaude help <command>` for all options.

### Find and read

| Command | What it does | Example |
| --- | --- | --- |
| `find <query>` (`discover`) | Search the registry. `--source skills.sh` or `--source all` also searches skills.sh. | `ayclaude find postgres --limit 3` |
| `search [query]` (`s`) | Search the marketplace by text, type or category. | `ayclaude search react --type skill` |
| `browse` (`b`) | Browse all content. | `ayclaude browse --sort popular` |
| `info <package>` | Show the details of one package. | `ayclaude info owner/repo@skill` |
| `use <skill>` | Print the audited SKILL.md to stdout and install nothing. | `ayclaude use owner/repo@skill` |
| `recommendations` (`recs`) | Suggest packages based on what you have. | `ayclaude recommendations` |
| `health [package]` | Show the health score of a package. | `ayclaude health owner/repo@skill` |
| `compare <packages...>` | Compare packages side by side. | `ayclaude compare pkg-a pkg-b` |
| `search-history` (`history`) | Show your past searches. | `ayclaude search-history` |

### Install and manage

| Command | What it does | Example |
| --- | --- | --- |
| `add [packages...]` (`install`, `i`) | Install skills. A pack URL installs a pack. | `ayclaude add owner/repo@skill -a cursor codex` |
| `agents` | List agents found on this machine. `--all` lists every supported id. | `ayclaude agents --all` |
| `list` (`ls`) | List installed packages. | `ayclaude list --format json` |
| `update [packages...]` (`upgrade`) | Update installed packages. | `ayclaude update --all` |
| `updates` | Check which packages have updates. | `ayclaude updates --install` |
| `uninstall <package>` (`remove`, `rm`) | Remove a package from every agent it was installed to. | `ayclaude uninstall my-skill` |
| `rollback <skill>` | Restore the previous version from its backup. | `ayclaude rollback my-skill --list` |
| `deps <skill>` | Install a skill's npm or pip dependencies, scoped to the skill folder. | `ayclaude deps my-skill --yes` |
| `import <file>` | Map a skills.sh `skills-lock.json` to audited skills. | `ayclaude import skills-lock.json` |
| `bundle <action> [id]` | Install a curated bundle. | `ayclaude bundle install react-dev-stack` |

### Check what you have

| Command | What it does | Example |
| --- | --- | --- |
| `audit` | Check every installed skill in every agent. Exits 1 if anything is flagged. | `ayclaude audit --json` |
| `restore <skill>` | Put back the locked snapshot of a skill that changed on disk. | `ayclaude restore my-skill` |
| `lint <path>` | Check your own SKILL.md or skill folder, offline. | `ayclaude lint ./my-skill` |

### Publish and account

| Command | What it does | Example |
| --- | --- | --- |
| `init [name]` | Create a skill folder, or set up the CLI folders with no name. | `ayclaude init my-skill` |
| `push` | Publish the skills in the current GitHub repository. | `ayclaude push` |
| `login` | Sign in with a device code. | `ayclaude login` |
| `logout` | Sign out and remove stored credentials. | `ayclaude logout` |
| `whoami` | Show who you are signed in as. | `ayclaude whoami` |

### Organize and settings

| Command | What it does | Example |
| --- | --- | --- |
| `config <action> [args...]` | Get or set CLI settings (`api-url`, `telemetry`). | `ayclaude config set telemetry off` |
| `favorite <action> [id]` (`fav`) | Keep favorite packages and collections. | `ayclaude favorite add owner/repo@skill` |
| `workspace <action> [id]` | Manage team workspaces. | `ayclaude workspace --list` |
| `template <action> [id]` | Start a new package from a template. | `ayclaude template --list` |
| `stats` | Show CLI and platform statistics. | `ayclaude stats` |
| `troubleshoot` (`debug`) | Run diagnostics. | `ayclaude troubleshoot` |
| `help [command]` | Show help. | `ayclaude help add` |

## Lockfile

Remote installs write `ayc-lock.json` in the project (`~/.ayc/lock.json` with `--global`): owner, repo, skill, audited commit, snapshot SHA-256, manifest signature and agents.

```bash
ayclaude install                 # install what the lockfile says
ayclaude install --frozen        # exactly the lockfile; fail on any commit or hash mismatch
```

## Packs

`ayclaude add https://www.ayclaude.com/p/<id>` (or `ayclaude add p/<id>`) installs a pack: a list of skills, each pinned to one audited commit. Every skill goes through the normal install path. If any skill in the pack was revoked, hidden or replaced by a newer version, the CLI installs nothing and says which. Choose the agent once for the whole pack with `-a`.

## Security model

Skills run inside your coding agent, so the CLI checks them before they get there.

1. **Audit before install.** The registry audits a skill at one exact commit and keeps a snapshot of those files. The CLI installs only audited snapshots, and prints the commit it installed. A skill that changes upstream is audited again before users get the new version.
2. **Signed manifest.** The registry signs, with an Ed25519 key, a manifest of what is installable: owner, repo, skill, commit, snapshot SHA-256 and licence. The CLI has the public keys built in and refuses to install anything the manifest does not cover or whose signature does not verify.
3. **Hash verified before write.** The download is checked against the signed SHA-256 before any file is placed. Each folder written is checked again against the snapshot hash. A mismatch stops the install and leaves your existing files as they were.
4. **Revocations.** The registry publishes a signed list of revoked skills. `ayclaude audit` checks your skills against it, and a pack with a revoked skill installs nothing.
5. **`ayclaude audit` on your machine.** It checks every skill you have, no matter which tool installed it, in every detected agent and in `~/.claude/plugins`:
   - Skills in `ayc-lock.json` are hashed the same way install does and compared with the recorded hash. Dependencies installed after the fact (`node_modules`, `.deps`) are ignored. Lockfiles from older versions have no hash, so those skills show `yes (no hash)` and are not compared.
   - Known-bad files are judged by content, not only by name: Windows (PE), Linux (ELF) and macOS (Mach-O) binaries, an executable next to `libcurl.dll`, `.dll`, `.exe`, `.scr`, `.bat`, `.cmd` and `.ps1` files, and zero-width or bidirectional control characters in `SKILL.md`.
   - Revoked skills, from the public list (cached for one hour). If the list cannot be fetched you get a warning and the other checks still run. Extra rules can be published at `GET /api/ioc-rules`.

   Files are read on this machine only. The CLI sends no skill names, paths or file contents. `ayclaude lint` is fully offline.
6. **Pinned dependencies.** The CLI's own dependencies are pinned to exact versions. A skill's own dependencies install only when you agree, scoped to the skill folder, with npm lifecycle scripts off (`--ignore-scripts`), and never globally.

This repository holds the whole CLI source, so you can read exactly what runs.

## Telemetry and how to turn it off

After a successful `add`, the CLI reports the install so the leaderboards on ayclaude.com can count it.

- **Sent:** the skill (owner, repo, name), its commit, the agent ids you installed for, and the CLI version.
- **Never sent:** file paths, host names, user names or account ids. The server does not keep your IP address (it keeps a salted hash that changes every day and is wiped after two days).
- The first time, the CLI prints a notice and sends nothing for that install. After that it sends one small request per install, never waits for it, and gives up after 1.5 seconds.

Turn it off with any one of these:

```bash
ayclaude config set telemetry off
export DO_NOT_TRACK=1
export AYC_TELEMETRY=0
```

It is also off whenever a CI system is detected. The source is in [src/core/telemetry.ts](./src/core/telemetry.ts).

## Build from source

```bash
npm ci
npm test
npm run build
```

Set `AY_CLAUDE_API_URL` to point the CLI at a different registry, for example a local test server.

## Documentation

- [Supported agents](./docs/AGENTS.md)
- [Changelog](./CHANGELOG.md)
- [Developer documentation](./docs/DEVELOPER_DOCUMENTATION.md)
- [Architecture](./docs/ARCHITECTURE.md)
- [Security plan](./docs/SECURITY_PLAN.md)
- [Claude Code integration](./docs/CLAUDE_CODE_INTEGRATION.md)
- [Cross-platform guide](./docs/CROSS_PLATFORM.md)

## Contributing

Contributions are welcome. Fork the repository, create a branch, make your change with tests, and open a pull request.

## License

MIT. See [LICENSE](./LICENSE).

## Support

- Package: [@ay-claude/cli on npm](https://www.npmjs.com/package/@ay-claude/cli)
- Repository: [GitHub](https://github.com/walidboulanouar/ay-claude-templates)
- Issues: [GitHub Issues](https://github.com/walidboulanouar/ay-claude-templates/issues)
