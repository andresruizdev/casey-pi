# casey-pi plugin v0.1 (phase F2)

Pi/Gentle Shell extension that turns session events (settled / waiting / error) into HMAC-signed webhook POSTs for the Grok Bot gateway, with config, local log and disk outbox.
Source: private `PLAN.md` (gitignored), sections §5, §8, §9.1, §12.2. Quotes below are verbatim from it; personal values replaced by placeholders.

## Specs

- **S1 (F2 acceptance)** — "`casey-pi` v0.1: eventos `settled/waiting/error` → webhook firmado; config; log; outbox." / "Una sesión de prueba que termina produce **1** POST válido en ≤ 30 s; una que espera aprobación produce `session.waiting` en ≤ 5 s; error de proveedor produce `session.error`; con el webhook caído hay reintentos y **no** se pierde ni se duplica el evento; el agente de la sesión **nunca** se frena (medido); firma inválida es rechazada por el gateway."
- **S2 (RF-05/06/07)** — "El plugin avisa por webhook cuando una sesión **termina** (`agent_settled`) con su resultado (completed / error / aborted)." / "El plugin avisa cuando la sesión **queda esperando** una decisión (`ui_prompt_start`)." / "El plugin avisa cuando hay un **error** (resultado `error`)."
- **S3 (§8.3 events)** — `agent_before_settle`: "**No** devuelve nada (no pedir continuación). Guarda `completed` o `error`." `agent_settled` → `session.settled`: "Si `event.aborted` → `aborted`. Debounce 20 s por sesión. Si `outcome === "error"` se envía como `session.error`." `ui_prompt_start` → `session.waiting` "con `prompt.kind` y `prompt.title`" / "**Sin** opciones ni texto largo. Se envía de inmediato (sin debounce largo)." `ui_prompt_end` → "`session.resumed` (opcional)". `session_start` → "`session.started` (opcional, apagado por defecto)" / "Inicializa estado y la UI (`setStatus` vacío)." `session_shutdown`: "vacía la cola (flush rápido, máx. 1 s)" / "No bloquear el cierre." "cuando el resultado es `error`, el extracto usa el `errorMessage` del último mensaje del asistente (se redacta igual)."
- **S4 (RNF-01)** — "**Nunca bloquear ni romper el agente.** Todo handler del plugin envuelto en try/catch, envío en segundo plano, timeout de red 5 s." / "el plugin nunca debe lanzar ni bloquear el turno."
- **S5 (RNF-02, §8.7)** — "**Privacidad por defecto:** solo metadatos + un extracto corto (≤ 300 caracteres) y redactado; nunca salida de herramientas, diffs ni archivos. Configurable (incluso apagar el extracto)." / "Nunca incluir: salida de herramientas, diffs, contenido de archivos, variables de entorno, rutas fuera de `cwd`, texto completo de mensajes largos." Redaction: "regex de secretos (sk-ant-, ghp_, AKIA, Bearer, claves privadas, .env)".
- **S6 (RNF-03, §8.7 signing)** — "cada POST firmado con HMAC-SHA256 y marca de tiempo" / "HMAC-SHA256 sobre `timestamp + "." + cuerpo`, cabeceras `X-Casey-Timestamp`, `X-Casey-Event-Id`, `X-Casey-Signature: sha256=<hex>`. El secreto **no** se loguea ni se envía." / "Solo HTTPS al host del webhook configurado; sin seguir redirecciones a otros hosts."
- **S7 (RNF-04)** — "rate-limit global y por sesión, debounce de `settled` (coalescer en 20 s), reintentos con backoff exponencial (1 s → 60 s, máx. 5), cola persistente corta en disco (≤ 200) para no perder eventos si se reinicia el agente."
- **S8 (RNF-05, §8.6 config)** — "**Configurable** por archivo (`<agentDir>/casey.json`, permisos 0600) y por variables de entorno; el secreto **no** va en el repo ni en logs." / "Las variables de entorno ganan sobre el archivo." Variables: "`CASEY_ENABLED`, `CASEY_WEBHOOK_URL`, `CASEY_WEBHOOK_SECRET`, `CASEY_HOST`, `CASEY_DRY_RUN`". Fields and defaults: `enabled: true`, `host`, `webhookUrl`, `secretFile`, `events {settled:true, waiting:true, error:true, started:false, resumed:false}`, `excerpt {enabled:true, maxChars:300, redact:true}`, `debounceSeconds: 20`, `rateLimit {perMinute:10, perSessionPerMinute:4}`, `retry {maxAttempts:5, baseMs:1000, maxMs:60000}`, `outbox {maxItems:200}`, `timeoutMs: 5000`, `dryRun: false`.
- **S9 (RNF-06)** — "**Idempotente:** cada evento lleva `id` (UUID) y `seq` por sesión; recibirlo dos veces no duplica avisos."
- **S10 (RNF-07)** — "funciona en modo `rpc` (servidor/Desktop) y en `tui`; en `json/print` (sin UI) no llama a métodos de UI."
- **S11 (RNF-08, §8.1)** — "solo `node:crypto`, `node:fs` y `fetch` nativos." / "Tipos desde `@earendil-works/pi-coding-agent` (peer/dev, **no** en `dependencies`)." / "`package.json` con keyword `pi-package` y `"pi": { "extensions": ["./extensions/casey.ts"] }`." / "Fijar `peerDependencies` de pi en `>=1.10.0`."
- **S12 (RNF-09)** — "un log local rotativo (`<agentDir>/casey/casey.log`) con eventos enviados/fallidos, sin secretos."
- **S13 (RNF-10)** — "funciones puras (armar payload, redactar, firmar, debounce) testeadas con `node --test`; un modo `dryRun` que imprime el payload sin enviarlo."
- **S14 (§9.1 payload `casey.event/1`)** — fields `schema` ("Siempre `casey.event/1`"), `id`, `seq`, `ts` ("ISO-8601 con zona"), `host`, `type` (`session.settled`, `session.waiting`, `session.resumed`, `session.error`, `session.started`, `casey.request`, `heartbeat`), `session {piId, relayId, file, title, cwd}` (`relayId` "probablemente `null`"), `state` (`working`, `idle`, `waiting` o `error`), `outcome` (`completed`, `error` o `aborted` | null), `prompt` ("`{ "kind": "confirm", "title": "¿Permitir ejecutar ...?" }` (título recortado a 200)"), `request` (null in v0.1), `excerpt` ("≤ 300 caracteres, redactado"), `turns`.

## Tasks

| ID | Specs | Route | Commit |
|----|-------|-------|--------|
| T1 Scaffold package (package.json, tsconfig, typecheck + test scripts) | S11, S13 | inline | — |
| T2 Pure core: redact, payload, sign | S5, S6, S9, S14 | inline, test-first | — |
| T3 Config loader (file + env + secretFile, 0600 check) | S8 | inline, test-first | — |
| T4 Sender: debounce, rate limit, retry/backoff, timeout, outbox, dryRun, log | S4, S6, S7, S12, S13 | inline, test-first | — |
| T5 Extension wiring (events → state → sender, UI guards) | S1–S4, S10 | inline, test-first | — |
| T6 README install/config docs + local webhook receiver for manual verification | S1, S6, S8 | inline | — |

## Log

- **L1** (user, 2026-12-15): "Hola Claude, como vas? Vamos a comenzar este nuevo proyecto, inicia ssd, memoria en engram o todo lo necesario. Para comenzar lee el archivo PLAN.md de la carpeta para que entiendas todo el contexto del proyecto, el proyecto está limpio así que comenzamos de 0, ya que el documento tiene información sensible, de momento agreguémoslo a .gitignore, junto con lo que recomiendes evitar subir en la estructura del proyecto cuando lo crees, hazme preguntas si las tienes Comencemos."
- **L2** (user decisions): start with F2 plugin v0.1; license MIT; payload = metadata + redacted excerpt (Q6); workflow ODD.
- **L3** (evidence, pi 1.10.0 docs/types): `agent_before_settle` carries `outcome` (skipped on abort); `agent_settled` = `{aborted}`; `ui_prompt_start/end` = `{kind, title?}`, not awaited; whether permission approvals fire `ui_prompt_start` is unverified (PLAN V3); handlers may be awaited → enqueue only, send fire-and-forget.
- **L4** (agent technical decisions, PLAN leaves open): `ts` in UTC; debounce applies to `settled` only, keyed by session, and `error`/`waiting` bypass it; rate-limited events stay queued in the outbox (never dropped silently); outbox = `<agentDir>/casey/outbox.jsonl`, oldest dropped past `maxItems` with a log line; log rotates at 1 MiB keeping 3 files; `turns` = count of `agent_before_settle` runs in the session; `title` falls back to session name, then cwd basename; error excerpt taken from the last assistant message's `errorMessage` in `ctx.sessionManager` entries; no default `webhookUrl`/`secretFile` (no personal defaults); non-HTTPS URL disables sending unless `dryRun`.
