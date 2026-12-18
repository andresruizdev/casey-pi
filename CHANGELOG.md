# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.1] - 2026-12-18

### Added

- `docs/GATEWAY.md`: the gateway contract for the Grok Bot side (signature, status codes, ordering and `seq` resets, delivery limits, how Casey answers), notification profiles, and the F5 work still open.

### Fixed

- A reply with `(re: <requestId>)` marks only that request `replied` (full id, or a unique prefix of at least 8 characters); an unknown, too short or ambiguous id marks nothing and is logged. Without `(re: ...)` a `[Casey]` RPC reply still marks every pending request.
- `/casey-note (re: <requestId>) <text>` now marks that request `replied`; plain notes leave pending requests alone.
- `(re: <requestId>)` is also recognized after leading parenthesized labels such as `(Casey Code)`; a `(re: ...)` later in the text is ignored.
- The `[Casey]` prefix is removed or kept only as a whole word in notes, `gs send` and the RPC input handler (`[Casey]Code ...` is text).

## [0.1.0] - 2026-12-16

First release: phases F1–F4 of the plan.

### Added

- **Session notifications (F2):** HMAC-signed `casey.event/1` webhooks for `session.settled` (debounced), `session.error` and `session.waiting` (Gentle Shell permission approvals included), plus opt-in `session.started` / `session.resumed`. Signature header `X-Casey-Signature: t=<unix seconds>,v1=<hex>`.
- Delivery that never blocks the agent: per-session disk outbox, ordered retries with backoff, rate limits, 5 s timeout, 1 s flush on shutdown, `dryRun`, rotating redacted log, retention of stale outbox/state files.
- Privacy by default: metadata plus a short redacted excerpt; linear-time redaction of keys, tokens, URL credentials and sensitive pairs; paths outside the session folder hidden.
- Configuration in `<agentDir>/casey.json` and `CASEY_*` variables, with bounds and fail-closed switches.
- **`gs` CLI (F1, F3):** `gs list`, `gs read`, `gs tail` over the local `gentle-shell-server` or SSH, read-only RPC allowlist; `gs send` writes one `[Casey]` message only with `--confirm`.
- **Commands (F3, F4):** `/casey <text>` sends a `casey.request` with redacted context; `/casey status`, `list`, `pause` (machine-wide), `resume`; `/casey-note <text>` posts a note card without an agent turn.
- **UI (F4):** status chip (`Casey: N pending` / `Casey replied`), widget of pending requests, error toasts only for real webhook failures, styled note card in the terminal.
- Reference webhook receiver (`scripts/receiver.ts`) and end-to-end check with a real pi (`npm run e2e`).

### Deprecated

- Spanish command names `/casey estado|lista|pausar|reanudar` and `/casey-nota` (use the English names). Each use is logged as `deprecated alias used` in `casey.log`; they will be removed in a later version.

[Unreleased]: https://github.com/andresruizdev/casey-pi/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/andresruizdev/casey-pi/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/andresruizdev/casey-pi/releases/tag/v0.1.0
