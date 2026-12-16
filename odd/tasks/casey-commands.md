# Casey commands (phase F3): /casey, /casey-nota, gs send

Lets the user ask Casey for help from inside a session (`/casey <texto>` → signed `casey.request` webhook with redacted context), lets Casey leave a note without an LLM turn (`/casey-nota`), and lets Casey write into a session with `gs send`. Source: private `PLAN.md` §5.1, §7.1, §7.3, §8.3-§8.5, §9.1, §11, §12.2; quotes are verbatim, personal values replaced. `/casey estado|lista|pausar|reanudar` stay in F4 (user decision, L2).

## Specs

- **S1 (F3 acceptance)** — "`/casey probar` en Desktop llega al gateway con contexto; el agente responde `[Casey] ...` en esa sesión; la respuesta se ve en Desktop **y** en `gs`; el chip pasa a "pendiente" → "Casey escribió"."
- **S2 (RF-08, §8.4 /casey)** — "`/casey <texto>` manda el pedido del usuario + contexto de la sesión al webhook; el agente contesta dentro de esa sesión." / "Genera `requestId`, arma payload `casey.request` (texto del usuario + contexto: cwd, título, últimos N mensajes **resumidos y redactados**, estado), lo envía, guarda "pendiente", `setStatus("casey","Casey: 1 pendiente")` y `notify("Enviado a Casey (id corto)")`. Responde sin turno de LLM." N = 6 messages, 300 characters each (user decision, L2).
- **S3 (§9.1 request field)** — "`request` | objeto \| null | Para `casey.request`: `{ "id": "...", "text": "...", "context": { ... } }`." / type enum includes "`casey.request`".
- **S4 (§8.7 privacy, still binding)** — "Nunca incluir: salida de herramientas, diffs, contenido de archivos, variables de entorno, rutas fuera de `cwd`, texto completo de mensajes largos."
- **S5 (RF-09, §8.3 reply detection)** — "Chip de estado en Desktop/TUI: "Casey: pendiente" / "Casey escribió" / vacío." / "`input` con `source === "rpc"` y texto que empieza por `[Casey]` | llegó un mensaje del agente de Grok Bot | (local, no se envía) | Quita "pendiente" del chip, pone "Casey escribió"; devuelve `{action:"continue"}`."
- **S6 (RF-10, §8.4 /casey-nota)** — "`/casey-nota <texto>`: el agente deja una **nota sin turno de LLM** (tarjeta en el chat)." / "el plugin hace `pi.sendMessage({customType:"casey.nota", content:"[Casey] ...", display:true}, {triggerTurn:false})`. En Desktop sale como tarjeta (aspecto **no confirmado**) y no dispara al agente."
- **S7 (§7.3 gs send)** — "`gs send <id> "texto" [--steer\|--follow-up]` | Prefija `[Casey] `, manda `prompt` (con `streamingBehavior` si `isStreaming`), espera `agent_settled` (timeout configurable) y devuelve `get_last_assistant_text`. **Requiere pedido explícito del usuario en el chat antes de ejecutarse**". Code guard: without `--confirm` it only prints what it would send and exits 1 (user decision, L2).
- **S8 (§7.1 write rules)** — "`prompt` responde al instante con `disposition: started | queued | handled`; el trabajo sigue después. El cliente espera `agent_settled`." / "Si el usuario y el agente escriben a la vez, caen en la misma cola del agente de la sesión; la CLI revisa `isStreaming` y usa `followUp` por defecto." / "Un mensaje del agente se ve **como si lo hubiera escrito el usuario** (no hay autor). Por eso el prefijo `[Casey]`."
- **S9 (RF-04, §7.3 CLI rules, still binding)** — "nunca emite `extension_ui_response` ni `answer`; ignora los `extension_ui_request` (solo los reporta); una sola conexión SSH por comando; sale con código ≠ 0 si el servidor o el wrapper deniegan."
- **S10 (§8.4 reply convention)** — "Respuesta del agente a un pedido: manda por RPC un `prompt` `[Casey] (re: <requestId>) ...` → es un mensaje de usuario normal que **sí** dispara un turno del agente de la sesión (útil cuando debe actuar), o usa `/casey-nota` cuando solo es información."

## Tasks

| ID | Specs | Route | Commit |
|----|-------|-------|--------|
| T1 Plugin: `/casey <texto>` (casey.request + context + pending + chip + notify), reply detection on `input`, `/casey-nota` | S1-S6, S10 | gentle-ai-worker (parallel) | 668fd90 ✓ |
| T2 `gs send` (write path separate from the read-only allowlist, `--confirm`, steer/follow-up, wait for settle, last text, `--re <requestId>`) | S1, S7-S10 | gentle-ai-worker (parallel) | be52cee ✓ |
| T3 README, real-host check (V11 with the user's OK), review, PR | S1 | inline | — |

## Log

- **L1** (user, 2026-12-15): "Vamos con esa tanda y luego F3"; then "Sí, mergear #4 y arrancar F3".
- **L2** (user decisions, 2026-12-15): scope "Solo el núcleo de F3" (`/casey <texto>`, `/casey-nota`, `gs send`, chip pending → "Casey escribió"; estado/lista/pausar/reanudar in F4); context "Últimos 6 mensajes, 300 chars c/u" (cwd, título, estado y los últimos 6 mensajes de usuario/asistente resumidos); `gs send` "Sí: exigir --confirm" (without `--confirm` it only shows what it would send and exits 1).
- **L3** (agent decisions, PLAN leaves open):
  - `requestId` = random UUID; short id = first 8 hex chars, shown in `notify`.
  - `casey.request` goes through the existing sender/outbox (signed, retried, ordered); it is never debounced and never superseded; it is sent even when `events.*` are off, but not when Casey is disabled/not sendable (then `notify(..., "warning")` explains why and nothing is stored as pending).
  - `context` = `{ cwd, title, state, messages: [{ role: "user"|"assistant", text }] }`: last 6 user/assistant text messages (thinking, tool calls and tool results dropped), each redacted then cut to 300 chars, built from the session entries; `state` is `working` when the agent is streaming else `idle`. `request.text` is redacted and cut to 2000 chars.
  - Pending requests are per session, persisted next to `seq`/`turns` in `state/<id>.json` (bounded to the last 20); the chip shows `Casey: N pendiente(s)`; a `[Casey]` input from RPC clears all pending of that session and shows `Casey escribió`; the chip is cleared on the next user (non-Casey) input.
  - `/casey-nota` is a separate command `casey-nota`; empty text → usage notify; content gets the `[Casey] ` prefix unless it already has it.
  - `gs send` uses a separate write client (`sendPrompt`) that can only build a `prompt` record; the read-only allowlist stays unchanged; `extension_ui_response`/`answer` remain impossible. Default `streamingBehavior`: `followUp` when `isStreaming` (S8), `--steer` overrides; settle timeout default 300 s (`--timeout`); `--no-wait` returns after the `prompt` response; `--re <requestId>` builds `[Casey] (re: <requestId>) <texto>`. Exit codes as gs (4 on settle timeout). The message itself is never redacted (it is what Casey chose to write), but printed output is.
- **L4** (evidence): T1 RED 19/19 then GREEN; T2 RED retroactive (whole test file failing against a copy without `send`), then 12/12 GREEN; combined typecheck clean, 229/229, e2e OK. T2 choices: dry run contacts no server; `disposition: handled` does not wait; `--json` keeps progress on stderr. Unverified until the real check: the real `prompt` response shape and whether a queued followUp's wait ends on the right `agent_settled` (pi documents settled as firing only when no queued continuation remains).
