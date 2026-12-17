# casey-pi

**Casey for Grok Bot** — a pi / Gentle Shell extension that reports what your coding sessions are doing. When a session finishes, hits an error, or waits for your decision, the extension sends an HMAC-signed webhook POST to a gateway you configure, so a remote agent (Casey) can follow sessions running on a host.

**Status:** v0.1.0 — session notifications (`settled`, `waiting`, `error`), `/casey` requests and notes, status chip and widget, machine-wide pause, and the `gs` CLI to list, read, follow and (with `--confirm`) write to sessions. See [CHANGELOG.md](./CHANGELOG.md).

## Requirements

- Node.js >= 22.19
- pi (Gentle Shell) >= 1.10.0

## Install

```sh
# Quick try, for the current run only
pi -e ./casey-pi

# Install from a local checkout (every session loads whatever that checkout contains)
pi install ./casey-pi

# Install a fixed release (recommended for daily use; needs git access to the repository)
pi install git:github.com/andresruizdev/casey-pi@v0.1.0
```

With Gentle Shell use `gentle-shell install <source>` instead of `pi install`; `gentle-shell list` shows what is installed and `gentle-shell remove <source>` uninstalls it. Installing a tag keeps your sessions on a fixed version while you work on a checkout. Day-to-day operation on a host (upgrades, rollback, troubleshooting) is in [docs/OPERATIONS.md](./docs/OPERATIONS.md); plans are in [ROADMAP.md](./ROADMAP.md).

The extension is inert until a webhook URL and a shared secret are configured (see below). Problems are written to the local log, never surfaced as agent errors.

## Configuration

Config file: `<agentDir>/casey.json`, where `agentDir` is `$PI_CODING_AGENT_DIR` (a leading `~` is expanded) or `~/.pi/agent`. Keep it and the `secretFile` at mode `0600`; a looser mode logs a warning. An invalid file disables Casey.

Environment variables override the file:

| Variable | Overrides |
|----------|-----------|
| `CASEY_ENABLED` | `enabled` (`0`/`false`/`no`/`off` disable) |
| `CASEY_WEBHOOK_URL` | `webhookUrl` |
| `CASEY_WEBHOOK_SECRET` | the value read from `secretFile` |
| `CASEY_HOST` | `host` |
| `CASEY_DRY_RUN` | `dryRun` |

**Prefer `secretFile` over `CASEY_WEBHOOK_SECRET`.** An agent launched by a service manager (or a desktop app) may not inherit your shell exports, while a file is always readable. The secret is never logged or sent; it is only the HMAC key.

### Example

```json
{
  "host": "my-host",
  "webhookUrl": "https://gateway.example.com/hooks/casey",
  "secretFile": "~/.config/casey/secret",
  "events": { "started": false, "resumed": false }
}
```

Put the shared value in the file named by `secretFile` and restrict both files (`chmod 600`).

### Fields

All fields are optional. Invalid values fall back to the default and are reported in the log.

| Field | Default | Meaning |
|-------|---------|---------|
| `enabled` | `true` | Master switch. |
| `host` | machine hostname | Name reported in every event. |
| `webhookUrl` | `null` | Destination. **HTTPS is required.** |
| `secretFile` | `null` | File holding the shared secret (`~` is expanded; a relative path is resolved against `agentDir`). |
| `events.settled` | `true` | Send `session.settled`. |
| `events.waiting` | `true` | Send `session.waiting`. |
| `events.error` | `true` | Send `session.error`. |
| `events.started` | `false` | Send `session.started`. |
| `events.resumed` | `false` | Send `session.resumed`. |
| `excerpt.enabled` | `true` | Include a short text excerpt. |
| `excerpt.maxChars` | `300` | Excerpt length limit. |
| `excerpt.redact` | `true` | Redact secrets and outside paths in the excerpt. |
| `debounceSeconds` | `20` | Quiet time before `session.settled` is sent. |
| `rateLimit.perMinute` | `10` | Sends per minute per process (each Gentle Shell session runs in its own process). |
| `rateLimit.perSessionPerMinute` | `4` | Sends per minute per session. |
| `retry.maxAttempts` | `5` | Attempts before a warning is logged. |
| `retry.baseMs` | `1000` | First backoff delay (doubles each attempt). |
| `retry.maxMs` | `60000` | Backoff ceiling. |
| `outbox.maxItems` | `200` | Max queued events per session. |
| `timeoutMs` | `5000` | Network timeout per request. |
| `dryRun` | `false` | Write payloads to `casey.log` instead of sending. No URL or secret needed. |

Invalid values are reported in `casey.log` and never make Casey send more than intended:

- A switch that is not a JSON boolean (for example `"false"` as a string) **fails closed**: `enabled`, `excerpt.enabled` and `events.*` become `false`, `excerpt.redact` and `dryRun` become `true`.
- Numbers have upper bounds; a value outside its range falls back to the default: `timeoutMs` ≤ 60000, `debounceSeconds` ≤ 3600, `excerpt.maxChars` ≤ 2000, `outbox.maxItems` ≤ 10000, `rateLimit.*` ≤ 1000, `retry.maxAttempts` ≤ 100, `retry.baseMs` and `retry.maxMs` ≤ 3600000 (a `baseMs` above `maxMs` is reduced to `maxMs`).

Tip: start with `"dryRun": true` (or `CASEY_DRY_RUN=1`) and inspect `<agentDir>/casey/casey.log`.

## Events

| Type | When | Timing |
|------|------|--------|
| `session.settled` | The agent finished; `outcome` is `completed` or `aborted`. | Debounced (`debounceSeconds`, default 20 s) |
| `session.error` | The turn ended with an error. The excerpt is the error message. | Immediate |
| `session.waiting` | The session asks for a decision; carries the prompt `kind` and `title` (no options). | Immediate |
| `session.resumed` | The prompt was answered. Opt-in (`events.resumed`). | Immediate |
| `session.started` | A session started. Opt-in (`events.started`). | Immediate |
| `casey.request` | The user ran `/casey <text>` (see below). Sent even when `events.*` are off. | Immediate |

Gentle Shell permission approvals do fire `ui_prompt_start`, so they produce `session.waiting` (verified on a real host).

The extension never asks the agent to continue and never blocks a turn.

## Asking Casey from a session

```text
/casey <text>         send a request to Casey with a short, redacted context of this session
/casey status         show whether Casey can send, whether it is paused, pending requests and the last event
/casey list           show the last 10 requests of this session: sent / replied / failed
/casey pause          stop automatic events on every session of this machine (/casey <text> keeps working)
/casey resume         resume automatic events
/casey-note <text>    leave a note card in the chat without starting an agent turn (Casey uses it over RPC)
```

- `/casey <text>` sends a signed `casey.request` event and runs no LLM turn. Its `request` field is `{ id, text, context }`: `text` is the request (redacted, up to 2000 characters) and `context` is `{ cwd, title, state, messages }` with the last 6 user/assistant messages, each redacted and cut to 300 characters (no thinking, tool calls, tool results, diffs or files). The status chip shows `Casey: 1 pending` and a notification shows `Sent to Casey (<short id>)`. If Casey is disabled or cannot send, it warns and stores nothing.
- Casey answers inside the session with a message that starts with the whole word `[Casey]` (`[Casey]Code ...` is not a reply; by convention `[Casey] (re: <requestId>) ...`, see `gs send`). When such a message arrives over RPC the chip shows `Casey replied` until your next message. With `(re: <requestId>)` only that request becomes `replied` (the full id or a unique prefix of at least 8 characters of a pending one; labels such as `(Casey Code)` may precede it: `[Casey] (Casey Code) (re: <requestId>) ...`); without it every pending request does.
- `/casey-note <text>` adds the `[Casey] ` prefix and posts a `casey.note` card with `triggerTurn: false`. `/casey-note (re: <requestId>) <text>` also marks that one request `replied`; a note without `(re: ...)` leaves pending requests alone.
- A `(re: ...)` later in the text is not a reference. A `(re: ...)` that matches no pending request, names a prefix shorter than 8 characters, or matches more than one, marks nothing and writes `reply id not found` / `reply id ambiguous` to `casey.log`.
- The prefix is recognized only as a whole word: `[Casey]Code ...` or `[Casey Code] ...` get `[Casey] ` added in front. Casey bots should identify themselves as `(Casey Code) ...` after the prefix, never as `[Casey Code]`.
- **Deprecated Spanish aliases:** `/casey estado|lista|pausar|reanudar` and `/casey-nota` still work exactly like their English names so existing callers (such as a Grok Bot routine using `/casey-nota` over RPC) keep working. They are not offered in completions, every use writes a `deprecated alias used` line (with the alias name) to `casey.log`, and they will be removed in a later version; `/casey-nota` still shows in the slash menu as "Deprecated alias of /casey-note". Notes already stored as `casey.nota` keep rendering.
- A subcommand is recognized only when it is the whole argument: `/casey status of the build?` is a request, not `status`. In the terminal, `/casey ` completes the four keywords.
- **Pause** is a machine-wide "do not disturb": `/casey pause` creates `<agentDir>/casey/paused`, and while it exists no session sends `session.*` events (they are skipped, not queued). `/casey <text>` requests still go out. `/casey resume` from any session removes it.
- **Request status:** `sent` when queued, `failed` when the webhook rejects it or retries run out (back to `sent` if it is delivered later), `replied` when a `[Casey]` reply arrives.
- **What you see:**
  - a status chip (`Casey: N pending` / `Casey replied`); in Desktop it is an icon next to the composer whose tooltip shows the text (verified: an eye icon with the text as its tooltip);
  - while requests are pending, a `casey` widget with up to 6 lines `• <id> <status> <text>`; in Desktop it is a chip labeled `casey` next to the composer that opens a card with the lines, in the terminal it shows below the editor;
  - the output of `/casey`, `status` and `list` as the command's result card (Desktop) or a notification (terminal); in a Desktop session with no messages yet the result card is not drawn, but the request is still sent (check it with `/casey list`);
  - a toast **only** for real webhook failures (an event rejected, or retries exhausted), at most one every 10 minutes per process (each Gentle Shell session is its own process);
  - `/casey-note` messages as a `casey.note` card (in Desktop: a collapsible card with an ⓘ icon, the title `casey.note` and the text); in the terminal they get a "Casey" style when `@earendil-works/pi-tui` is available (it always is inside pi). The note is also part of the session's LLM context, so the agent knows what Casey said.

## Payload

`POST` with `Content-Type: application/json`, schema `casey.event/1`:

```json
{
  "schema": "casey.event/1",
  "id": "3f0c9a52-6d1e-4c9b-8a57-2f1d7e4b9c10",
  "seq": 7,
  "ts": "2026-01-15T10:32:08.120Z",
  "host": "my-host",
  "type": "session.waiting",
  "session": {
    "piId": "a1b2c3d4",
    "relayId": null,
    "file": "/home/user/.pi/agent/sessions/example.jsonl",
    "title": "my-project",
    "cwd": "/home/user/projects/my-project"
  },
  "state": "waiting",
  "outcome": null,
  "prompt": { "kind": "confirm", "title": "Allow running the tests?" },
  "request": null,
  "excerpt": null,
  "turns": 3
}
```

`id` is a UUID and `seq` increases per session, so receivers can deduplicate. `state` is one of `working`, `idle`, `waiting`, `error`. `outcome` is `completed`, `error`, `aborted` or `null`.

### Privacy

Only metadata plus an optional excerpt of at most 300 characters (the last assistant message, or the error message for `session.error`) is sent. Prompt titles are truncated to 200 characters. The excerpt, the prompt title and the session title all go through the same redaction and path hiding.

- **Never sent:** tool output, diffs, file contents, environment variables, full long messages, prompt options.
- **Redacted** (before truncation): private key blocks (including PGP), `sk-` / `sk-ant-` keys, Stripe `sk_`/`rk_` keys, GitHub, GitLab `glpat-` and npm `npm_` tokens, AWS access key ids, Slack `xox*` tokens, Google `AIza` keys, JWTs, `Bearer` tokens (any case), URL credentials (`scheme://user:[REDACTED]@host`, also a long token used alone as userinfo), sensitive `key: value` / `key=value` pairs anywhere in the text, including URL query strings and `&`-joined bodies (password, pass, passphrase, secret, token, credential, api key, access key, private key, auth; quoted values up to the closing quote), `--password <value>`-style flags, and `.env`-style `KEY=value` lines, also when quoted in Markdown lists or blockquotes.
- **Paths:** replaced by `[path]` when they point outside the session `cwd`: absolute paths (after resolving `..`, also with single spaces such as `/home/bob/my file.txt`), `~/...`, `../...`, `$HOME/...`, `%USERPROFILE%\...`, Windows drive paths and `file://` URLs. Bare system roots (`/etc`, `/home`, `/Users`, ...) are hidden too. Other URLs are left intact.
- **Limits:** redaction is pattern based, so a secret with no known prefix, key name or URL position is not detected. Unquoted values end at whitespace. Path hiding does not cover UNC paths, other single-component paths (`/usr`) or every non-ASCII or trailing-space form. Keep `excerpt.enabled: false` if that is not enough for your data.
- The local log redacts the same way and always stays valid JSON lines.
- Set `excerpt.enabled: false` to send no excerpt at all.

## Webhook security (for receivers)

Every request carries:

| Header | Value |
|--------|-------|
| `X-Casey-Signature` | `t=<unix seconds>,v1=<hex>` (Stripe style) |
| `X-Casey-Timestamp` | Unix seconds, same value as `t` (informational) |
| `X-Casey-Event-Id` | Event UUID |

`v1` is `HMAC-SHA256(key, t + "." + rawBody)` in hex, where the key is the shared secret. A receiver must:

1. Read `t` and `v1` from `X-Casey-Signature` and verify `v1` over the **raw** body, using a constant-time comparison.
2. Reject a `t` more than 5 minutes from now. Use the signed `t`, not `X-Casey-Timestamp`.
3. Reject (or ignore) event ids it has already processed.
4. Answer `2xx` once the event is accepted.

```js
import { createHmac, timingSafeEqual } from "node:crypto";

const seen = new Set(); // use a persistent, expiring store in production

export function accept(key, headers, rawBody) {
  const parts = Object.fromEntries(
    (headers["x-casey-signature"] ?? "").split(",").map((p) => p.trim().split("=", 2)),
  );
  const { t, v1 } = parts;
  if (!t || !v1 || !/^\d+$/.test(t) || Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const expected = createHmac("sha256", key).update(`${t}.${rawBody}`).digest("hex");
  if (expected.length !== v1.length) return false;
  if (!timingSafeEqual(Buffer.from(expected), Buffer.from(v1))) return false;
  // Deduplicate on the signed body id: X-Casey-Event-Id itself is not covered by the HMAC.
  const id = JSON.parse(rawBody).id;
  if (!id || seen.has(id)) return false;
  seen.add(id);
  return true;
}
```

What the gateway should do with each event type (status codes, ordering, triage) is in [docs/GATEWAY.md](./docs/GATEWAY.md).

`src/sign.ts` exports `verify(key, headers, body)`, which does the signature and age checks (and `parseSignature(header)`). `scripts/receiver.ts` is a small reference receiver.

## Delivery guarantees

- Events go to a per-session outbox on disk (`<agentDir>/casey/outbox/<session>.jsonl`) before sending, so they survive an agent restart. Resuming a session re-sends what is left.
- A single background worker sends with a 5 s timeout by default. It never blocks the agent, and handler errors are caught and logged. Within a session, events go out in enqueue order: a later event is never sent while an earlier one of the same session is waiting for a retry.
- Retries use exponential backoff (1 s up to 60 s) on network errors, timeouts, `408`, `429` and `5xx`. After `retry.maxAttempts` a warning is logged and the event stays queued, retried at the maximum delay.
- `2xx` removes the event. Other `4xx` and any `3xx` (redirects are not followed) count as rejected: the event is dropped and logged.
- When the outbox exceeds `outbox.maxItems`, the oldest events are dropped and logged.
- On shutdown, pending debounced events are enqueued and delivery gets at most 1 s.
- Only first attempts use the rate limit (`rateLimit`); retries never consume slots, and rate-limited events wait in the outbox (deferred together, one write).
- When a newer event of a session is enqueued, its unsent `session.waiting` events are superseded: removed from the outbox and logged, so stale "waiting" alerts do not pile up.
- A new agent run cancels a pending debounced `session.settled`; `turns` and the excerpt are captured when the settle is scheduled, and `turns` is kept per session across restarts.
- When the sender stops (shutdown or reload) it finishes the current attempt, aborts any in-flight request (also one started before the 1 s flush) and sends nothing more. Invalid outbox lines are skipped and logged, and an unexpected worker error backs off instead of retrying at once.

**Limitation (v0.1):** the outbox of a session that is never resumed is not re-sent by other sessions.

**Retention:** when a session starts, Casey deletes the empty outbox files of other sessions that were not modified in the last hour, and the `state/` files untouched for 30 days whose outbox is empty. A non-empty outbox is never deleted. The sweep looks at most at 1000 entries per directory and never blocks the session.

## Files written

All under `<agentDir>/casey/`:

| Path | Content |
|------|---------|
| `casey.log` | JSON-lines log, redacted; rotates at 1 MiB, keeps the live file plus 3 backups (`casey.log.1`-`.3`) |
| `outbox/*.jsonl` | Pending events, one file per session |
| `state/*.json` | Per-session `seq` and `turns` counters, pending `/casey` request ids (last 20), the last 10 requests and the last event's delivery status |
| `paused` | Present only while `/casey pause` is active (machine-wide) |

## `gs`: read sessions from the command line

`gs` is a small CLI (no dependencies) over `gentle-shell-server`. It lists sessions, reads their chat and follows them live, on the same machine or over SSH. It never answers approval prompts, and the only command that writes to a session is `gs send`, which needs `--confirm`. From a checkout run `node bin/gs.ts ...` (or `npm link` to get `gs` on the PATH).

```sh
gs list [--json]                                  # sessions, state, pi id, messages, title, folder + total
gs read <id> [--last N] [--full] [--last-text] [--json]
gs tail <id> [--json]                             # live events until Ctrl+C
gs send <id> <text...> --confirm [--steer|--follow-up] [--re <requestId>] [--timeout <s>] [--no-wait] [--json]
```

- `<id>` is the server id, the pi session id (the `session.piId` of a webhook event), or a unique prefix of either.
- `read` shows the last 20 turns by default; tool calls and results are one-line summaries unless `--full`. `--last-text` prints only the last assistant text.
- `tail` prints assistant text, tool start/end, `[agent_end]` / `[agent_settled]`, errors, and approval prompts as `[waiting] <kind>: <title>`; it only reports them.
- `send` writes **one** message into the session, prefixed `[Casey] ` (with `--re <id>`: `[Casey] (re: <id>) ...`). Run it only when the user explicitly asked for it: with YOLO permissions a message can lead the session agent to commit or push. Without `--confirm` it only prints what it would send and exits `1`, without contacting the server. When the session is working it is queued with `followUp` (`--steer` interrupts instead). It waits for an `agent_settled` received after the server accepted the prompt (`--timeout` is an integer 1–86400 s, default 300; `--no-wait` returns after the server accepts it). If the prompt was accepted but the wait ends without a settle (exit `4` on timeout, `3` if the server closes), the message says it was delivered and must not be resent (`--json`: `{id, disposition, delivered: true, settled: false, error}`), reports approval prompts as `[waiting] ...` without answering them, and prints the last assistant text. The message itself is sent as written; printed output is redacted.
- All printed text goes through the same redaction as the webhook payload.

### Remote hosts

```sh
gs --host user@host [--port 443] [--key ~/.ssh/agent_key] list
```

Environment equivalents: `GS_HOST`, `GS_SSH_PORT`, `GS_SSH_KEY`. Over SSH, `gs` uses `BatchMode=yes` and `IdentitiesOnly=yes`, reuses one connection per command (`ControlMaster`), and only runs `gentle-shell-server list --json` and `gentle-shell-server rpc <id>` remotely, so it also works behind a forced-command wrapper that allows just those. Only read-only RPC commands are ever sent (`get_state`, `get_messages`, `get_last_assistant_text`, `get_entries`, `get_session_stats`).

Exit codes: `0` ok, `1` usage, `2` session not found or ambiguous, `3` server/SSH error or denied, `4` timeout.

The server lists only the sessions it runs; a `gentle-shell` started directly in a terminal does not appear.

## Development

```sh
npm install
npm test            # node --test unit tests
npm run typecheck   # tsc --noEmit
npm run e2e         # real pi run against a mock provider and a local HTTPS receiver (needs openssl)
npm run receiver    # standalone reference receiver
```

## License

MIT — see [LICENSE](./LICENSE).
