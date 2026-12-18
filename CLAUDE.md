# CLAUDE.md

Guidance for coding agents working in this repository.

## What this is

casey-pi ("Casey for Grok Bot") is a pi / Gentle Shell extension plus the `gs` CLI. The extension reports session events to a Grok Bot gateway through HMAC-signed webhooks and adds `/casey` commands; `gs` lets the Grok Bot agent list, read, follow and (only with `--confirm`) write to sessions. Start with [README.md](./README.md), then [docs/OPERATIONS.md](./docs/OPERATIONS.md) and [ROADMAP.md](./ROADMAP.md).

## Layout

| Path | Role |
|------|------|
| `extensions/casey.ts` | Extension entry: loads config, registers handlers and commands (`registerCasey`) |
| `src/plugin.ts` | Event handling, `/casey` commands, chip/widget, toasts |
| `src/commands.ts` | Subcommand parsing, aliases, `status`/`list` output |
| `src/sender.ts` | Outbox, ordering, retries, rate limit, outcome hook |
| `src/payload.ts`, `src/redact.ts` | `casey.event/1` payload, excerpts, redaction, path hiding |
| `src/config.ts`, `src/state.ts`, `src/pause.ts`, `src/retention.ts`, `src/log.ts`, `src/ui.ts`, `src/render.ts`, `src/sign.ts` | Config, per-session state, machine-wide pause, cleanup, log, UI guards, TUI note card, HMAC |
| `src/gs/*`, `bin/gs.ts` | The `gs` CLI (transport, RPC client, list/read/tail/send) |
| `scripts/e2e.ts`, `scripts/receiver.ts` | End-to-end check with a real pi; reference webhook receiver |
| `test/*.test.ts` | `node --test` suites (fake pi, fake server, fake ssh) |
| `odd/tasks/*.md` | Feature specs (`S#`), tasks and decision logs (`L#`) — read them before changing a feature |

## Commands

```sh
npm install          # dev dependencies only (no runtime dependencies)
npm run check        # typecheck + all unit tests — must stay green
npm run e2e          # real pi + mock provider + local HTTPS receiver (needs openssl)
node bin/gs.ts --help
```

## Rules

- **TypeScript ESM, no build step** (pi loads `.ts` through jiti). Keep **zero runtime dependencies**; pi packages are peer/dev only.
- **Never block or break the host agent:** handlers are synchronous, guarded, and never await the network; delivery happens in the background.
- **Privacy:** only metadata and short redacted excerpts leave the machine. Redact **before** any clipping, and keep every redaction or path regex **linear-time** (add a 200k-character test); never put literal U+2028/U+2029 in a regex literal.
- **`gs` safety:** the read RPC client has a fixed read-only allowlist; `extension_ui_response`/`answer` must stay impossible; `gs send` writes only with `--confirm`.
- **Tests first:** write the failing test, see it fail, then fix. Assert observable behavior through public entry points.
- **Secrets and personal data never go into the repo:** no `casey.json`, secret files, logs, outboxes, real hostnames, domains, usernames or home paths. `PLAN.md` is a private, gitignored planning document.
- **Commits:** Conventional Commits, no AI attribution of any kind.

## Workflow (Git Flow)

- Branch from `develop` (`feat/…`, `fix/…`, `docs/…`), preferably in a separate git worktree; open PRs to `develop`.
- Releases: `release/vX.Y.Z` → PR to `master` → annotated tag `vX.Y.Z` + GitHub release → merge back into `develop` (see docs/OPERATIONS.md).
- Live Gentle Shell sessions run the installed **tag**, not the checkout. Never install the checkout and a tag at the same time. Test unreleased code with `npm run check`/`npm run e2e`, or follow docs/OPERATIONS.md for a one-off live session.
- Large changes get an `odd/tasks/<feature>.md` document (specs quoted verbatim from the request, tasks, log) before code.
