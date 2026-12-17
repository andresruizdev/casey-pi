# Gateway contract (F5)

What the Grok Bot gateway and its agent (Casey) do with the events casey-pi sends. Part 1 is the contract casey-pi implements (v0.1.0, plus the reply fix in PR #14 where marked) and must be followed as written. Part 2 is the proposed notification profiles and triage for the Grok Bot side, and Part 2b how Grok Bot splits the work between its webhook routine and its parent agent. Part 3 lists the F5 work that is not built yet.

Audience: the Grok Bot gateway and the Casey routine. Field-level details live in [README.md](../README.md) (Events, Payload, Webhook security, Delivery guarantees).

## Part 1 — Contract (implemented by casey-pi)

### Transport

- One `POST` per event to the configured HTTPS `webhookUrl`, `Content-Type: application/json`, body schema `casey.event/1`.
- Headers: `X-Casey-Signature: t=<unix seconds>,v1=<hex>`, plus the informational `X-Casey-Timestamp` and `X-Casey-Event-Id`.
- `v1 = HMAC-SHA256(sharedSecret, t + "." + rawBody)` in hex.

### What the gateway must do with every request

1. Verify `v1` over the **raw** body with a constant-time comparison. Fail → `401`.
2. Reject a signed `t` more than 300 s away from now (use `t`, never `X-Casey-Timestamp`). Fail → `401`.
3. Parse the body; no string `id` → `400`.
4. Deduplicate on the **body** `id` (the `X-Casey-Event-Id` header is not signed). Already seen → `200` and do nothing.
5. Store the event, answer `2xx` quickly, then process it asynchronously.

### Status codes and what casey-pi does with them

| Gateway answers | casey-pi does |
|-----------------|---------------|
| `2xx` | Event delivered, removed from the outbox. |
| `408`, `429`, `5xx`, timeout (5 s default), network error | Retries with backoff 1 s → 60 s, forever (a warning is logged after `retry.maxAttempts`). |
| Other `4xx`, any `3xx` | Event **dropped** for good and logged; the user sees an error toast. |

Consequences for the gateway:

- Delivery is best effort, not guaranteed. The per-session outbox keeps at most `outbox.maxItems` events (default 200); beyond that the **oldest** are dropped and only logged on the host, so the gateway may see gaps in a session's `seq`. The outbox of a session that is never resumed is not re-sent (each session sends its own). On close casey-pi has at most 1 s to flush. After `retry.maxAttempts` (default 5) the user sees an error toast at most once per 10 minutes while retries continue.
- Use `429`/`503` when it is temporarily unable to process (overloaded, database down). Never use `400`/`404` for a transient problem: the event is lost.
- Do not redirect; redirects are not followed.
- Respond within 5 s; do the triage after answering.
- The same event can arrive more than once (retry after a timeout whose request actually succeeded, session resumed with a pending outbox). Keep processed ids for at least **7 days** in a persistent store.
- If the gateway answers `2xx` and then loses the event, casey-pi does **not** send it again. Losing an event after `2xx` is the gateway's responsibility.

### Ordering

- `seq` increases per session (`session.piId`) and survives agent restarts. It can restart from 1 for a session whose casey-pi state file was removed (retention deletes state untouched for 30 days with an empty outbox) or was unreadable/corrupt. Within one session delivery is strictly in order (FIFO): an event being retried blocks the newer events of its session until it is delivered or dropped. After a gateway outage the oldest events therefore arrive **first**, and the gateway may receive a stale `waiting` for a decision that was already made.
- Different sessions are independent; there is no global order.
- To know a session's current state, keep the newest event per `session.piId`. An event is newer when its `seq` is higher **or** its `ts` is later than the stored newest event; an older `seq` with an earlier `ts` arriving late updates history, not the current state. A lower `seq` with a later `ts` means a reset: adopt it as the new current state and baseline.
- A `session.waiting` that was never attempted is **superseded** (removed) when a newer event of the same session is queued. A `waiting` that already had a failed attempt is **not** removed; it keeps blocking the newer events of its session and so arrives **before** them, possibly long after the fact. The gateway must **always** confirm that a `waiting` is the newest event of its session (see above) before alerting, and must also check its age: skip or downgrade a `waiting` whose `ts` is older than a few minutes, or wait a short settle delay (e.g. 30 s) for newer events of the session before alerting.

### Payload fields that matter for triage

| Field | Meaning |
|-------|---------|
| `id` | UUID, deduplication key. |
| `seq` | Per-session counter. |
| `ts` | ISO time on the host when the event was created. |
| `host` | Machine name from the casey-pi config. |
| `type` | See the table below. |
| `session.piId` | Stable session id; `gs read/tail/send <piId>` accepts it. |
| `session.title`, `session.cwd` | Human labels. The title is redacted; `session.cwd` (and `request.context.cwd`) is a raw absolute path, **not** redacted, and can contain the OS username. Show only its last path component (the project folder name) in notifications. `session.relayId` is always `null` in v0.1. |
| `session.file` | Local path of the session file. **Never show or forward it.** |
| `state` | `working`, `idle`, `waiting` or `error`. |
| `outcome` | `completed`, `aborted`, `error` or `null`. |
| `prompt` | Only for `session.waiting`: `{ kind, title }`, no options. |
| `request` | Only for `casey.request`: `{ id, text, context }`. |
| `excerpt` | Up to `excerpt.maxChars` characters (default 300, max 2000): last assistant message, or the error for `session.error`. Redacted unless the host sets `excerpt.redact: false`. May be `null`. |
| `turns` | Turns in the session so far. |

### Event types

| Type | Sent | Default |
|------|------|---------|
| `session.settled` | The agent finished; `outcome` `completed` or `aborted`. Debounced 20 s: a new run inside that window cancels it. | on |
| `session.waiting` | The session asks for a decision (including permission approvals). | on |
| `session.error` | The turn ended with an error. | on |
| `session.resumed` | The prompt was answered. | off (opt-in) |
| `session.started` | A session started. | off (opt-in) |
| `casey.request` | The user typed `/casey <text>`. Sent even when the other events are off or paused. | always |
| `heartbeat` | Reserved in the schema; **not emitted** in v0.1. | — |

`/casey pause` stops every `session.*` event on that machine (they are skipped, not queued); `casey.request` still arrives. Silence from a host is therefore not proof that nothing happened.

### How Casey answers inside a session

| Goal | Channel | Effect |
|------|---------|--------|
| Inform the user (answer a question, status, "done") | The message `/casey-note (re: <requestId>) <full answer text>` over the session RPC (`(re: ...)` only when it answers a `casey.request`); see "Sending a note" below | A `casey.note` card in the chat. **No agent turn starts.** Send the real text, not a placeholder such as `Note`. |
| Make the session agent act | `gs send <piId> "<text>" --confirm --re <requestId>` | A `[Casey] (re: <requestId>) ...` user message; the agent runs a turn. |
| Read before answering | `gs read <piId> [--last N]`, `gs read <piId> --last-text`, `gs tail <piId>` | Read-only. |

#### Sending a note

A note is exactly one raw RPC `prompt` command written to `gentle-shell-server rpc <piId>` (locally or over SSH), as one JSON line on stdin:

```json
{"type":"prompt","id":"<any unique id>","message":"/casey-note (re: <requestId>) <text>"}
```

The server answers with a `response` record carrying the same `id`. **Never send a note with `gs send`:** `gs send` prepends `[Casey] ` (`src/gs/write.ts`), so the text becomes a normal user message that starts an agent turn and, without a leading `(re: ...)`, marks every pending request of the session as replied. `gs send` is only for making the agent act.

Rules:

- **Default to `/casey-note`.** Use `gs send` only when the user explicitly asked Casey to make the session do something. Under YOLO permissions a sent message can lead the agent to commit or push.
- When answering a `casey.request`, always name it: `(re: <request.id>)` at the start of the note, or `--re <request.id>` with `gs send`. Only that request becomes `replied` (the full id or a unique prefix of a pending one). An id that matches no pending request, or more than one, marks nothing and is logged on the host as `reply id not found` / `reply id ambiguous`. *(Requires the fix in PR #14; v0.1.0 marks every pending request on a `[Casey]` RPC message and none on a note.)*
- A note without `(re: ...)` leaves pending requests alone. A `[Casey]` RPC message without `(re: ...)` marks every pending request of the session.
- Identify the bot after the prefix as `(Casey Code) ...`, or use no label. Never start a note or a `gs send` text with `[Casey Code]`: the plugin does not take it as the prefix and the message shows as `[Casey] [Casey Code] ...`.
- Never answer approval prompts. `gs` cannot do it by design; do not look for another way.
- A message starting with `[Casey]` is the only marker the session uses to recognize Casey; do not impersonate the user without it.
- Never put secrets or data from other sessions into a note or a sent message.
- The deprecated `/casey-nota` alias still works but will be removed; use `/casey-note`.

## Part 2 — Notification profiles and triage (proposed for Grok Bot)

Which events reach the user live is a user preference, not a fixed rule. Two profiles; the user picks one and can change it.

### Live profile (default — what the user asked for)

Every event is announced live, with a color per type:

| Event | Live message |
|-------|--------------|
| `session.settled` `completed` | 🟢 completed |
| `session.settled` `aborted` | 🟠 aborted |
| `session.waiting` | 🟡 waiting — `prompt.kind`: `prompt.title` |
| `session.error` | 🔴 error — `excerpt` |
| `session.started` / `session.resumed` | 🔵 started / resumed |

The 🔵 events are off by default in casey-pi: they need `"events": { "started": true, "resumed": true }` in the host's `casey.json`, and take effect when each session reloads the extension. The rules below (newest event of the session before a 🟡, collapsing repeated 🔴, never twice the same `id`) still apply.

### Quiet profile (alternative)

Only what needs the user is live; the rest goes to the digest.

| Event | Action | Notify the user now? |
|-------|--------|----------------------|
| `casey.request` | Handle it (see below). | It *is* the user talking; reply in the session. Notify outside only if the user asked for it. |
| `session.waiting` | Check it is still the newest event of the session and not stale (see Ordering: age of `ts`, or a short settle delay). If yes, alert with host, session title, `prompt.kind`, `prompt.title`. | **Yes**, once per waiting episode. |
| `session.error` | Alert with host, session title and `excerpt`. Collapse repeated errors of the same session within 10 minutes into one alert. | **Yes** (collapsed). |
| `session.settled` `completed` | Record for the digest. | No — unless the user asked to be told when this session finishes, or the previous event of the session was `waiting` or `error` (then send a short "back to normal" follow-up). |
| `session.settled` `aborted` | Record for the digest. | No. |
| `session.resumed` | Mark the open `waiting` alert as resolved (edit or close it if the channel allows). | No. |
| `session.started` | Record for the digest. | No. |

### Handling a `casey.request` (both profiles)

1. Read `request.text` and `request.context` (cwd, title, state, last 6 redacted messages). Read more with `gs read` only if needed.
2. Informational request → answer with `/casey-note (re: <request.id>) <text>` only.
3. Request to make the session do something → `gs send --confirm --re <request.id>` with a precise instruction. If the intent is unclear, ask with a note instead of acting.
4. Answer each request once. If the session already shows a `[Casey] (re: <id>)` message, do not answer again (duplicates and retries are possible).

### Rules for both profiles

- Respect a user-level "do not disturb" in Grok Bot on top of the machine `pause`; queue non-urgent alerts for the digest.
- Never notify the same event `id` twice, and never alert for a `waiting` superseded by a newer event of its session or older than the staleness limit (see Ordering).
- Do not repeat excerpts in group or shared channels; they can still contain data the pattern redaction does not catch.

## Part 2b — How Grok Bot splits the work

The contract in Part 1 is for the gateway as a whole. In Grok Bot it is shared by two pieces:

| Piece | Does | Does not have |
|-------|------|---------------|
| **Webhook routine** (light receiver) | The platform verifies the `t=,v1=` signature (`set_sender_secret`) and triggers the routine; the routine hands the event to the parent agent. | Its own storage, SSH. |
| **Parent agent** | Deduplication by `id` (7 days), current state by newest event (see Ordering), collapsing errors, the digest, and every answer through `gs` / `/casey-note`. | — |

- The parent keeps its state (processed ids, newest event per session, open alerts, answered requests) in a **file on the box**. Without that file there is no deduplication or ordering, and a request can be answered twice.
- **Assumption to verify:** the routine does not choose the HTTP status; the platform answers `2xx` before the routine runs. If so, the `429`/`503` advice in Part 1 cannot be applied, and delivery depends on the platform handing every accepted event to the routine. An event lost after that `2xx` is not re-sent by casey-pi.

## Part 3 — F5 work not built yet

| Item | Side | Notes |
|------|------|-------|
| Digest | Grok Bot | Periodic summary per host and session: settled/aborted/errors, turns, last excerpt, open waiting prompts. Built from stored events; needs no casey-pi change. |
| Dashboard | Grok Bot | Current state per session (newest event), open waiting prompts, recent errors, pending `casey.request`s, last time each host was heard from. |
| Heartbeat (RF-15) | casey-pi + Grok Bot | casey-pi would send `type: "heartbeat"` periodically per process so the gateway can tell "idle" from "plugin dead". Until then, the gateway must not treat a silent host as down. Proposed: every 15 min; gateway flags a host after 3 missed beats. Interval and whether a paused machine still beats are open decisions. |
| Auto-continue (RF-14) | casey-pi + Grok Bot | Casey sends a `gs send` continuation only for sessions that carry an explicit per-session instruction from the user. Never by default. How the instruction is recorded and expires is an open decision. |

Open questions for the Grok Bot side:

1. Notification channel(s), quiet hours, and how the user switches between the live and quiet profiles.
2. Digest frequency (daily? on demand?) and retention of stored events.
3. Heartbeat interval and pause behavior (see above).
4. How the user turns auto-continue on and off for a session.
