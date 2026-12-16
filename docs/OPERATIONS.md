# Operating casey-pi on a Gentle Shell host

How casey-pi is installed and run day to day on the host that runs Gentle Shell sessions, how to upgrade or roll back, and how to develop without affecting live sessions. User-facing behavior (events, commands, payload, security) is in the [README](../README.md).

## How it is installed

Every Gentle Shell session loads casey-pi from a **fixed release tag**, not from a working checkout:

```sh
gentle-shell install git:github.com/andresruizdev/casey-pi@v0.1.0
gentle-shell list          # shows git:github.com/andresruizdev/casey-pi@v0.1.0
```

- Gentle Shell clones the tag into `<agentDir>/git/github.com/andresruizdev/casey-pi` (with the default isolated home, `agentDir` is `~/.gentle-shell/agent`). No `npm install` is needed: there are no runtime dependencies, and the optional `@earendil-works/pi-tui` comes from pi itself.
- The repository is private. The clone works because git uses the `gh` credential helper (`gh auth git-credential`); a host without it needs another way to authenticate to GitHub.
- Sessions that are already open keep the version they started with; new sessions load the installed one.
- **Never install a checkout and a tag at the same time:** both would register `/casey` and the event handlers twice.

## Configuration on the host

| Path | Content | Mode |
|------|---------|------|
| `<agentDir>/casey.json` | Webhook URL, `secretFile`, switches (see README › Configuration) | `0600` |
| file named by `secretFile` | Shared HMAC secret, one line | `0600` |
| `<agentDir>/casey/casey.log` | Redacted JSON-lines log (`casey.log.1`-`.3` after rotation) | `0600` |
| `<agentDir>/casey/outbox/*.jsonl` | Pending events per session | `0600` |
| `<agentDir>/casey/state/*.json` | Per-session counters, pending and recent requests | `0600` |
| `<agentDir>/casey/paused` | Exists only while `/casey pause` is active (all sessions) | `0600` |

None of these files belong in the repository. A relative `secretFile` is resolved against `agentDir`. Prefer `secretFile` over `CASEY_WEBHOOK_SECRET`: sessions started by the server or Desktop may not inherit shell exports.

## Upgrade, roll back, remove

```sh
# upgrade to a new release
gentle-shell remove git:github.com/andresruizdev/casey-pi@v0.1.0
gentle-shell install git:github.com/andresruizdev/casey-pi@v0.2.0

# roll back: the same two commands with the versions swapped

# remove completely (config, log and state stay on disk)
gentle-shell remove git:github.com/andresruizdev/casey-pi@v0.1.0
```

After an upgrade, open a new session and check that `casey.log` shows one `loaded` line and, after the first turn, `event delivered`:

```sh
tail -n 5 ~/.gentle-shell/agent/casey/casey.log
```

## Releasing a new version (Git Flow)

1. Work happens on `feature/*`-style branches (`feat/…`, `fix/…`, `docs/…`) created from `develop`, merged into `develop` through pull requests.
2. To release: create `release/vX.Y.Z` from `develop`, update `CHANGELOG.md` and `package.json` `version`, open a PR to `master`, merge it, tag the merge commit `vX.Y.Z` (annotated), create the GitHub release from the changelog section, and merge the release branch back into `develop`.
3. Upgrade the host as above.

## Developing without touching live sessions

The checkout (for example `~/code/casey-pi`) is only for development; live sessions run the installed tag. To try unreleased code in a real session:

```sh
# one-off session with the checkout, after temporarily removing the tag
gentle-shell remove git:github.com/andresruizdev/casey-pi@v0.1.0
gentle-shell -- -e ~/code/casey-pi/extensions/casey.ts
# ...test...
gentle-shell install git:github.com/andresruizdev/casey-pi@v0.1.0
```

Most checks do not need a live session: `npm run check` (typecheck + unit tests) and `npm run e2e` (real pi with a mock model provider and a local HTTPS receiver) run entirely in temporary directories. Use separate git worktrees for parallel work so the main checkout stays on `develop`.

## `gs` on the host

`gs` is not installed globally; run it from a checkout (`node bin/gs.ts …`) or `npm link` it. It talks to the local `gentle-shell-server` (or one over SSH with `--host`), lists only server-run sessions (Desktop and server sessions, not a `gentle-shell` started directly in a terminal), and accepts the server id, the pi session id or a unique prefix.

Conventions for Casey (the Grok Bot agent):

- Read with `gs list`, `gs read`, `gs tail`; never answer approval prompts.
- To **inform**, use `/casey-note <text>` over RPC: it posts a `casey.note` card and starts no agent turn.
- To make the session agent **act**, and only when the user asked for it, use `gs send <id> "<text>" --confirm --re <requestId>`: it appears in Desktop as a normal user message prefixed `[Casey] (re: …)` and starts a turn (with YOLO permissions that can mean commits or pushes).

## Troubleshooting

| Symptom | Where to look / what to do |
|---------|----------------------------|
| No webhooks arrive | `casey.log`: `config issue` lines (missing URL/secret, non-HTTPS URL, bad JSON, loose file modes), `delivery failed`/`event rejected` lines; `/casey status` in a session shows the first config issue. |
| Gateway answers 401 | Signature mismatch: same secret on both sides? The header is `X-Casey-Signature: t=<unix>,v1=<hex>` over `t + "." + rawBody`; clocks within 5 minutes. |
| Nothing is sent but config is fine | `/casey status` → `Sending: paused since …`: run `/casey resume` (pause is machine-wide). |
| A request shows `failed` in `/casey list` | The webhook rejected it or retries ran out; a toast appears at most once every 10 minutes per session process. |
| `/casey` result card missing in Desktop | Desktop does not draw command result cards in a session with no messages yet; the request is still sent (`/casey list`). |
| `/casey` appears twice | A checkout and a tag are both installed: `gentle-shell list`, remove one. |

## Deprecated Spanish aliases

`/casey estado|lista|pausar|reanudar` and `/casey-nota` still work for older callers and log each use:

```sh
grep '"deprecated alias used"' ~/.gentle-shell/agent/casey/casey.log
```

When this prints nothing for a while, the aliases can be removed (see [ROADMAP.md](../ROADMAP.md)).
