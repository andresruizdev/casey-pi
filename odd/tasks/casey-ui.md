# Casey UI (phase F4): chip, widget, note card, /casey estado|lista|pausar|reanudar

Makes Casey visible and controllable inside sessions: status chip and a small widget of recent requests, a styled note card in the terminal, real-failure toasts only, and the `/casey estado`, `lista`, `pausar`, `reanudar` subcommands. Source: private `PLAN.md` §4.2, §5.1, §8.4, §8.5, §12.2, §14; quotes are verbatim.

## Specs

- **S1 (F4 acceptance)** — "En Desktop se ven el chip `casey` y la tarjeta de nota (o se documenta cómo se ven y se ajusta); `notify error` solo en fallos reales; en TUI el render opcional funciona."
- **S2 (RF-09, §8.5 Desktop)** — "Chip de estado en Desktop/TUI: "Casey: pendiente" / "Casey escribió" / vacío." / "Widget `casey` (máx. ~6 líneas: pedidos recientes) como chip." / §4.2: "`setWidget("casey",[líneas])` → Un **chip** con esas líneas. El `placement` (arriba/abajo del editor) se **ignora**."
- **S3 (§8.5 notify rule)** — "`notify(..., "error")` solo para fallos reales del webhook (¡no abusar!: es lo único que hace toast)." / §4.2: "`notify(msg,"info"|"warning")` → **No** hace toast ni suena; solo se captura como resultado del comando que se está ejecutando (tarjeta de resultado)."
- **S4 (§8.5 TUI)** — "Lo mismo + opcionalmente `registerMessageRenderer("casey.nota", ...)` para darle estilo, y `setWidget` bajo el editor." / "Sin UI: Nada: comprobar `ctx.hasUI` / `ctx.mode` antes de llamar a `ctx.ui.*`."
- **S5 (RF-11, §8.4 subcommands)** — "`/casey estado`, `/casey pausar`, `/casey reanudar`, `/casey lista` (pedidos y su estado)." / "`/casey estado` | Muestra pendientes y último evento enviado (tarjeta de resultado)." / "`/casey lista` | Lista de pedidos recientes y su estado (enviado / respondido / fallido)." / "`/casey pausar` · `/casey reanudar` | Apaga/enciende el envío de eventos (el comando `/casey` sigue funcionando)."
- **S6 (pause scope)** — pause applies to every session of the machine (user decision, L2); Q9: "¿Modo "silencio" (no molestar) para el plugin y los avisos? | Sugerencia: sí, `/casey pausar` y horario."
- **S7 (note card)** — `/casey-nota` keeps `sendMessage` so the note stays in the chat and in the LLM context (user decision, L2); §4.2: "Desktop lo agrega al transcript como **tarjeta** … **aspecto NO CONFIRMADO**".

## Tasks

| ID | Specs | Route | Commit |
|----|-------|-------|--------|
| T1 Subcommands, global pause, request history, widget, error toasts, TUI note renderer | S1-S7 | gentle-ai-worker | 4f830d7 ✓ |
| T2 README, real check on Desktop (V1/V2: chip, widget, card), review, PR | S1 | inline | — |

## Log

- **L1** (user, 2026-12-16): "Es algo de esto? Si no, dejalo y sigue con F4" (the phone Inbox chips are Gentle Shell's own, not Casey's).
- **L2** (user decisions, 2026-12-16): pause scope "Todas las sesiones de la máquina" (a global silence mode: a file in agentDir that every session respects; `/casey reanudar` from any session lifts it); note "Sí, que el agente la vea" (keep `sendMessage`, the note is in the chat and the LLM context, no turn).
- **L3** (evidence, pi 1.10.0 docs): `setStatus`, `setWidget(string[])`, `notify` are fire-and-forget `extension_ui_request`s in RPC; widget factories, `registerMessageRenderer` and `custom()` only draw in the TUI; `notify` info/warning in Desktop becomes the running command's result card, only `error` toasts; `getArgumentCompletions` runs in-process (likely TUI only).
- **L4** (agent decisions):
  - Subcommand parsing: `/casey estado|lista|pausar|reanudar` only when the whole argument is exactly that keyword (case-insensitive, trimmed); anything longer is a request text (`/casey estado del build?` is a request). `getArgumentCompletions` offers the four keywords.
  - Pause: file `<agentDir>/casey/paused` (written atomically, content = ISO timestamp + session id). While it exists, automatic events (`session.*`, heartbeat) are not enqueued (logged once per session as paused); `casey.request` from `/casey <texto>` still goes out (S5). Checked with one `stat` per would-be event, never blocking. `pausar` when already paused / `reanudar` when not paused are idempotent with an informative result.
  - Request history: per session in `state/<id>.json` (`requests`: last 10 `{id, text (redacted, ≤ 80 chars), at, status: "enviado"|"respondido"|"fallido"}`), backward compatible with `{seq, turns, pending}`. `enviado` on enqueue; `fallido` when the sender rejects it (non-retryable) or it hits `retry.maxAttempts`; `respondido` when a `[Casey]` reply arrives (marks every pending one).
  - `/casey estado` result (notify info → result card): sendable/disabled + first config issue, paused or not (and since when), pending count, last event sent (type, seq, delivery status, time). `/casey lista`: the last 10 requests with short id, status and text, newest first; "sin pedidos" when empty.
  - Widget `casey`: while there are pending requests, up to 6 lines `• <short id> <status> <text>`; cleared when nothing is pending (together with the chip rule from F3). Guarded by `hasUI`.
  - Error toasts: `notify(..., "error")` only when the webhook rejects an event (non-retryable 4xx/3xx, e.g. bad signature) or an event reaches `retry.maxAttempts`; at most one toast per 10 minutes per process, using the last known UI context; never for info.
  - TUI renderer: in the extension factory, dynamically import `@earendil-works/pi-tui`; if available, `registerMessageRenderer("casey.nota", …)` renders a bordered/colored "Casey" note; if the import fails, skip it (no crash). Add `@earendil-works/pi-tui` as an optional peer + dev dependency at the version pi 1.10.0 uses.
- **L5** (evidence, T1): typecheck clean, 263/263, e2e OK (the async extension factory loads under real pi). RED observed for the sender outcome hook and at module level for src/pause.ts, src/render.ts, src/commands.ts; src/state.ts history was implemented before its tests (no RED). Pause check sits in `emit()` before `seq` is assigned, so skipped events do not consume a seq; there is no heartbeat emitter yet. `@earendil-works/pi-tui` added as optional peer (`>=1.10.0`) and dev dependency `1.10.0`. Not verified here: S1 on Desktop (chip, widget, card) and the TUI renderer in a real terminal.
- **L6** (review + verify, cb1c643..ecc81fa): native review lineage review-8db532a4786c59c5 approved (risk/resilience/reliability/readability); independent verifier (risk item 5) passed S2/S3/S5/S6/S7, load survives a failed pi-tui import, no runtime dependencies, pause safe under 8 concurrent processes, skipped events keep seq. Fixed test-first: S4 blocker (widget now `belowEditor`), reanudar warns when the pause file cannot be removed, handlers/commands registered before the optional pi-tui import, widget refresh only for the outcome's own session, README toast limit "per process", note card keeps the bar on wrapped lines. 272/272, e2e OK. Not verified: Desktop look (V1/V2) and the TUI renderer in a real terminal.
