# English commands and messages

Renames every user-facing Casey command and message to English, keeping the Spanish names as temporary hidden aliases so the Grok Bot routine (which calls `/casey-nota` over RPC) keeps working. Applies on top of F3/F4 (`odd/tasks/casey-commands.md`, `odd/tasks/casey-ui.md`).

## Specs

- **S1 (commands)** — `/casey status`, `/casey list`, `/casey pause`, `/casey resume` replace `estado`, `lista`, `pausar`, `reanudar`; `/casey-note <text>` replaces `/casey-nota <texto>`. The exact-whole-argument rule stays; terminal completion offers only the English keywords.
- **S2 (aliases)** — the Spanish names keep working as hidden aliases: `estado|lista|pausar|reanudar` behave exactly like their English subcommand, and `/casey-nota` behaves exactly like `/casey-note`; they do not appear in completions, help or the command description. (User decision, L2.)
- **S3 (messages)** — every text the user sees is English: command descriptions and usage, notifications and result cards, the status chip (`Casey: 1 pending` / `Casey: N pending` / `Casey replied`), the widget lines, `status` output (`Casey: active` / `Casey: disabled (<issue>)`, `Sending: active` / `Sending: paused since <ISO>`, `Pending: N`, `Last event: <type> #<seq> (queued|delivered|failed) <ISO>` / `Last event: none`), `list` output (`Casey: recent requests` / `Casey: no requests`), request statuses `sent` / `replied` / `failed`, pause/resume and warning messages.
- **S4 (note card)** — new notes use `customType: "casey.note"`; the TUI renderer is registered for both `casey.note` and the legacy `casey.nota` (notes already stored in sessions keep rendering). The `[Casey] ` prefix and `triggerTurn: false` are unchanged.
- **S5 (compatibility)** — state files written by the Spanish version (`requests[].status` = `enviado` / `respondido` / `fallido`) load and display as `sent` / `replied` / `failed`; the pause file path and format are unchanged; the webhook payload (`casey.event/1`, `casey.request`) is unchanged.
- **S6 (docs)** — README and help text use only the English names; a short note lists the Spanish aliases as deprecated.

## Tasks

| ID | Specs | Route | Commit |
|----|-------|-------|--------|
| T1 Rename commands/messages, hidden aliases, note customType, state migration, tests | S1-S5 | gentle-ai-worker | 907ffbc ✓ |
| T2 README, review, PR, real check | S6 | inline | — |

## Log

- **L1** (user, 2026-12-16): "Merge 7 y luego cambiamos los comandos a inglés. Se me hacen raro que sea en español"
- **L2** (user decisions, 2026-12-16): scope "Comandos y mensajes" (preview: `/casey status` → `Casey: active`, `Sending: active`, `Pending: 2`, `Last event: casey.request #3 (delivered)`; `/casey list` → `41249102 sent  prueba F4-2`; chip `Casey: 2 pending`); compatibility "Alias temporales" (Spanish names keep working as hidden aliases until Casey's routine moves to `/casey-note`).
- **L3** (evidence, T1 907ffbc): RED 33/278 failing + typecheck errors after updating/adding tests; GREEN 278/278, typecheck clean, e2e OK. pi cannot hide a registered command, so `/casey-nota` stays in the slash menu with the description "Deprecated alias of /casey-note"; `/casey` completions and description list only English names. README rewritten to English names (T2).
- **L4** (user, 2026-12-16): "Si, dale. Hagamos ese cambio" — log every use of a deprecated Spanish alias so they can be removed once no caller uses them. After the routine change, a Casey note arrived as `casey.note` but the card cannot tell which command was used (both names post `casey.note`). Implemented test-first: `/casey-nota` and `/casey estado|lista|pausar|reanudar` write `deprecated alias used` with `alias` to casey.log; English names write nothing (RED 1 failing, GREEN 279/279). Also seen in that test: the routine sent `/casey-note Note` (only the word "Note" reached pi, which passes the full argument text) and answered an informational request with both a note and a `gs send` prompt that started an agent turn — routine-side issues, reported to the user.
