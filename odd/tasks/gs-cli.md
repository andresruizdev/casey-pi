# gs CLI (phase F1, read-only)

Node/TypeScript CLI, no runtime dependencies, that lets the Grok Bot agent (Casey) list, read and follow Gentle Shell sessions through `gentle-shell-server`, locally or over SSH.
Source: private `PLAN.md` (gitignored) §5.1, §7.1-§7.3, §10.2, §12.2, §14. Quotes are verbatim; personal values are placeholders. `gs send` is F3 and out of scope here.

## Specs

- **S1 (F1 acceptance)** — "Desde el entorno del agente: `gs list` muestra las mismas sesiones y la cuenta total que Desktop; `gs read <id>` muestra el chat; `gs` no emite jamás `extension_ui_response`."
- **S2 (RF-01)** — "El agente puede **listar** las sesiones del servidor (id, estado, título, carpeta) y decir **cuántas** hay."
- **S3 (RF-02)** — "El agente puede **leer el chat** de una sesión (últimos N mensajes, o todo) y el último texto del asistente."
- **S4 (RF-04, §7.3 rules)** — "El agente **nunca** responde preguntas/aprobaciones (`extension_ui_response`, `answer`)." / "nunca emite `extension_ui_response` ni `answer`; ignora los `extension_ui_request` (solo los reporta); una sola conexión SSH por comando; sale con código ≠ 0 si el servidor o el wrapper deniegan."
- **S5 (§7.3 transport)** — "Node/TypeScript, sin dependencias, por SSH con `-p 443 -i <llave-del-agente> -o BatchMode=yes -o IdentitiesOnly=yes`." Commands on the server: "`gentle-shell-server list --json` → `[{"id","state","title","cwd"}]` (`state`: working / idle / waiting / error; las cerradas con "deshacer" no salen)" and "`gentle-shell-server rpc <id>` → protocolo RPC de pi por stdin/stdout (JSONL)".
- **S6 (`gs list`)** — "`gs list [--json]` | `list --json` + para cada sesión `get_state` (título, `sessionFile`, `sessionId`, `messageCount`, `isStreaming`); imprime tabla y total."
- **S7 (`gs read`)** — "`gs read <id> [--last N] [--full]` | `get_messages`; formatea turnos (usuario / asistente / resultados de herramientas resumidos)." Also "el último texto del asistente" (S3) via `get_last_assistant_text`.
- **S8 (`gs tail`)** — "`gs tail <id>` | Muestra eventos en vivo (texto del asistente, herramientas, `agent_settled`) hasta Ctrl+C."
- **S9 (§7.3 id mapping)** — "`gs` mantiene una tabla `relayId ⇄ piSessionId ⇄ sessionFile` (la construye con `get_state`), porque el plugin conoce el id de pi y el servidor usa el id del relay".
- **S10 (§7.1 protocol facts)** — "`rpc` **no reenvía el historial** al conectarse: hay que pedirlo con `get_messages`." / "`rpc` es **un cliente más** de la sesión" / "Una **pregunta/aprobación** abierta se manda a todos los clientes y **gana la primera respuesta**. Por eso el agente de <redacted> no envía `extension_ui_response`: podría aprobar algo en nombre del usuario."
- **S11 (§10.2)** — "Por defecto, **solo lee** sesiones."

## Tasks

| ID | Specs | Route | Commit |
|----|-------|-------|--------|
| T1 Transport + RPC client (local/SSH spawn, JSONL request/response, read-only command allowlist, timeouts, exit codes) + `gs` entry/dispatcher + `gs list` | S1, S2, S4, S5, S6, S9, S10, S11 | gentle-ai-worker | 9965205, 46c166d ✓ |
| T2 `gs read` (turn formatting, `--last N`, `--full`, `--last-text`, redaction) | S1, S3, S7, S10 | gentle-ai-worker (parallel with T3) | 1c8789d ✓ |
| T3 `gs tail` (live events, reports `extension_ui_request` without answering, Ctrl+C) | S4, S8, S10 | gentle-ai-worker (parallel with T2) | 177ab1d ✓ |
| T4 README `gs` section, real-host check, review | S1, S5 | inline | see L5 ✓ |

## Log

- **L1** (user, 2026-12-15): "Si, exploralo" (explore gentle-shell-server for F1), then "1. En este repo 2. Si, me parece bien" — `gs` lives in casey-pi; F1 work happens in a separate worktree (`../casey-pi-gs`, branch `feat/gs-cli` from `develop`) so the installed checkout stays on `develop`.
- **L2** (evidence, host gentle-shell-server 0.1.36): `list --json` = flat array `{id, state, title, cwd}`, id is 16 hex chars; `rpc <id>` + `{"id":"q1","type":"get_state"}` returns `{id,type,command,success,data}` with `data.sessionId`, `data.sessionFile`, `isStreaming`, `messageCount`, `pendingMessageCount`; staying attached streams live events (`tool_execution_update`, `tool_execution_end`, `extension_ui_request`, ...). V6 answered: the plugin's `session.piId` equals `get_state.data.sessionId`. Standalone `gentle-shell` CLI sessions are not listed by the server. V7 (hibernated sessions) unverified.
- **L3** (agent decisions, PLAN leaves open): one entry `bin/gs.ts` (shebang `node`, `package.json` `bin.gs`), code under `src/gs/`. Transport: local `gentle-shell-server` by default; `--host`/`GS_HOST` switches to `ssh -T -o BatchMode=yes -o IdentitiesOnly=yes` with optional `--port`/`GS_SSH_PORT` and `--key`/`GS_SSH_KEY` (no personal defaults); `GS_SERVER_BIN` overrides the server command (tests use a fake server script). The RPC client sends only an allowlist of read-only commands (`get_state`, `get_messages`, `get_last_assistant_text`, `get_entries`, `get_session_stats`) and throws on anything else; it never writes `extension_ui_response`/`answer`. One SSH connection per command: every remote step of one `gs` invocation reuses a single SSH master connection (`-o ControlMaster=auto -o ControlPath=<private temp socket> -o ControlPersist=60`): the first connection becomes the master and later steps reuse it; `close()` ends it with `ssh -O exit`, and an orphaned master exits after 60 s idle; only the commands the optional `casey-gate` wrapper allows are ever run remotely (`gentle-shell-server list --json`, `gentle-shell-server rpc <id>`), never `sh -c`. Default RPC timeout 10 s. Output text is redacted with `src/redact.ts`. `<id>` accepts the server id, the pi session id, or a unique prefix of either (resolved through the S9 table). Exit codes: 0 ok, 1 usage, 2 not found/ambiguous, 3 server/SSH/denied error, 4 timeout.
- **L4** (agent fixes during integration): `ControlPersist=no` closed the master with its first client, so connections were not reused; now `ControlPersist=60` with explicit `ssh -O exit` (46c166d). The T1 dispatch test expected the stubs and was updated; the list tests' RPC timeout went from 300 ms to 1000 ms to avoid load flakes (83376a9). `.gitignore` now ignores the `node_modules` symlink of worktrees.
- **L5** (evidence, T4, real host gentle-shell-server 0.1.36): `npm run check` typecheck clean, 157/157 tests. `gs list` shows the same 3 sessions and total as `gentle-shell-server list --json`, with pi id, messages and streaming from `get_state` (S1, S2, S6, S9). `gs read <pi-id prefix> --last-text` and `--last 4` work (S3, S7); the duplicated last text comes from the server's `get_last_assistant_text`, not from gs. `gs tail` attached to a live session printed tool start/end, assistant text, `[agent_end]`, `[agent_settled]` and detached on SIGINT (S8). No command outside the read-only allowlist was sent (fake-server logs in tests, S4). Not verified here: the SSH path against a real remote host (Casey runs it from the agent environment), V7 hibernated sessions.
