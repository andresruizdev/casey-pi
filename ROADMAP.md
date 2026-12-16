# Roadmap

Where casey-pi stands and what comes next. Released versions are in [CHANGELOG.md](./CHANGELOG.md); per-feature specs and decision logs are in `odd/tasks/`.

## Phases

| Phase | Scope | Status |
|-------|-------|--------|
| F0 | Server and access on the host | Done (outside this repo) |
| F1 | `gs list`, `gs read`, `gs tail` (read-only) | **Done** — v0.1.0 |
| F2 | Plugin notifications: `settled`, `waiting`, `error` → signed webhook; config, log, outbox | **Done** — v0.1.0 |
| F3 | `/casey <text>`, `/casey-note`, `gs send --confirm`, reply detection | **Done** — v0.1.0 |
| F4 | Status chip, widget, note card, `/casey status|list|pause|resume`, error toasts | **Done** — v0.1.0 |
| F5 | Grok Bot side: gateway triage rules, digest, dashboard | Next (mostly in Grok Bot) |
| Publication | Public repository and/or package registry | Not planned yet (repository stays private) |

Verified on a real host: V3 (permission approvals produce `session.waiting`), V5 (`gentle-shell install <source>` works), V6 (`session.piId` = `get_state.sessionId`), V11 (RPC messages look like user messages; `[Casey]` is the only marker), V1/V2 (how the note card, status chip and widget look in Desktop).

## Next

### Short term

- **Remove the deprecated Spanish aliases** (`/casey estado|lista|pausar|reanudar`, `/casey-nota`) once `casey.log` shows no `deprecated alias used` lines for a few days. Keep the `casey.nota` renderer so old notes still render.
- **Casey's Grok Bot routine** (outside this repo): send the real note text with `/casey-note` (it sent only `Note`), and answer informational requests with a note only; use `gs send` only when the session agent must act.

### F5 — Grok Bot side

- Gateway contract document: what Casey does on each event type (`session.settled`, `session.waiting`, `session.error`, `casey.request`), when to notify the user and when to stay quiet, deduplication by the signed body `id`.
- Digest of session activity and a dashboard page in Grok Bot.
- Heartbeat event (RF-15) so the gateway can detect a dead plugin.
- Auto-continue only with an explicit per-session instruction (RF-14, Q5).

### Open checks

- `gs` over SSH against a remote host (only the local server was exercised).
- V7: behavior of `gs` with a hibernated session.
- The `casey.note` terminal renderer in a real TUI session.

### Known limitations (non-blocking)

- Redaction is pattern based: secrets with no known prefix, key name or URL position are not detected; unquoted values end at whitespace; some path forms (UNC, `/usr`-style single components) are not hidden.
- Rate limits and the error-toast throttle are per process (one Gentle Shell session = one process).
- `gs`: a failed `get_state` makes resolution by pi id report "not found"; `read`/`tail` enrich every session before resolving; `tail` over SSH has no keep-alive; Ctrl+C during resolution can leave the SSH master for up to 60 s.
- Retention examines at most 1000 entries per directory and does not log when it hits the cap.
- An outbox of a session that is never resumed is not re-sent by other sessions.

### Before any public release

- Rewrite or squash history so commits do not carry a personal email (use the GitHub `noreply` address).
- Decide on a registry: GitHub Packages needs the scoped name `@andresruizdev/casey-pi`, `publishConfig.registry = https://npm.pkg.github.com`, no `"private": true`, and a token with `write:packages`.
