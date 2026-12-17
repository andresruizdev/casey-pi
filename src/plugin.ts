/**
 * Session event handling, independent of the pi runtime so it can be tested
 * with plain objects. Every handler only records state or enqueues an event:
 * it never awaits the network and never throws into the agent.
 */
import { randomUUID } from "node:crypto";
import { basename, join } from "node:path";
import type { LoadedConfig } from "./config.ts";
import type { Logger } from "./log.ts";
import { buildContextMessages, buildEvent, makeExcerpt, requestText, type EventType, type Outcome, type CaseyEvent, type CaseyRequest, type SessionState } from "./payload.ts";
import { completions, deprecatedAlias, formatStatus, formatList, parseSubcommand, widgetLines, type Subcommand } from "./commands.ts";
import { isPaused, pauseInfo, resume, setPaused } from "./pause.ts";
import { sweepRetention } from "./retention.ts";
import { createSender, Debouncer, type DeliveryOutcome, type Sender } from "./sender.ts";
import { REQUEST_TEXT_SHOWN, safeName, SeqStore } from "./state.ts";
import { notify, setStatus, setWidget, type UiContext } from "./ui.ts";

export interface CaseyContext extends UiContext {
  cwd: string;
  isIdle?(): boolean;
  sessionManager: {
    getSessionId(): string;
    getSessionFile(): string | undefined;
    getSessionName(): string | undefined;
    getBranch?(): unknown[];
  };
}

export interface CaseyDeps {
  loaded: LoadedConfig;
  /** <agentDir>/casey */
  baseDir: string;
  log: Logger;
  makeSender?: (sessionId: string, onOutcome?: (event: CaseyEvent, outcome: DeliveryOutcome) => void) => Sender;
  /** Clock for retention (tests inject it). */
  now?: () => number;
}

interface Run {
  sender: Sender;
  outcome: Outcome | null;
  text: string | null;
  error: string | null;
}

interface MessageLike {
  role?: unknown;
  content?: unknown;
  errorMessage?: unknown;
}

const SHUTDOWN_FLUSH_MS = 1000;
const CASEY_PREFIX = "[Casey]";
const CHIP_REPLIED = "Casey replied";
/** `[Casey]` as a whole word at the start: "[Casey]Code" is not the prefix. */
const PREFIX_WORD = /^\[Casey\](?:\s|$)/;

/**
 * The `<id>` of `(re: <id>)` when it comes first after an optional `[Casey]` prefix and any
 * leading parenthesized labels such as `(Casey Code)`; null otherwise. Single forward scan.
 */
export function replyRef(text: string): string | null {
  const t = text.trim();
  let i = 0;
  if (t.startsWith(CASEY_PREFIX)) i = CASEY_PREFIX.length;
  for (;;) {
    while (i < t.length && /\s/.test(t[i]!)) i++;
    if (t[i] !== "(") return null;
    const close = t.indexOf(")", i);
    if (close < 0) return null;
    const inner = t.slice(i + 1, close);
    if (inner.includes("(")) return null;
    const m = /^re:\s*([^)\s]+)\s*$/.exec(inner);
    if (m) return m[1]!;
    i = close + 1;
  }
}
const TOAST_INTERVAL_MS = 10 * 60_000;

export type SendMessage = (
  message: { customType: string; content: string; display: boolean },
  options?: { triggerTurn?: boolean },
) => unknown;

const pendingChip = (n: number): string | undefined => (n > 0 ? `Casey: ${n} pending` : undefined);

function lastAssistant(messages: unknown): { text: string | null; error: string | null } | null {
  if (!Array.isArray(messages)) return null;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as MessageLike | null;
    if (!m || m.role !== "assistant") continue;
    const text = Array.isArray(m.content)
      ? m.content
          .filter((p: { type?: unknown; text?: unknown }) => p?.type === "text" && typeof p.text === "string")
          .map((p: { text: string }) => p.text)
          .join(" ")
      : typeof m.content === "string"
        ? m.content
        : "";
    return { text: text.trim() || null, error: typeof m.errorMessage === "string" ? m.errorMessage : null };
  }
  return null;
}

export function createCasey(deps: CaseyDeps) {
  const { config, secret, sendable } = deps.loaded;
  const { log } = deps;
  const active = config.enabled && sendable;
  const seqs = new SeqStore(join(deps.baseDir, "state"));
  const debouncer = new Debouncer();
  const runs = new Map<string, Run>();
  /** Sessions whose chip currently reads "Casey replied". */
  const replied = new Set<string>();

  const clock = deps.now ?? Date.now;
  /** Sessions already logged as paused (one log line per session). */
  const pausedLogged = new Set<string>();
  /** Last UI context seen: sender callbacks arrive outside any handler. */
  let lastCtx: CaseyContext | null = null;
  let lastToastAt = -Infinity;

  /** Marks the request named by a reply; logs and returns false when the id is unknown or ambiguous. */
  function markReply(sessionId: string, ref: string): boolean {
    const result = seqs.respondRequest(sessionId, ref);
    if (result === "replied") return true;
    log.warn(result === "ambiguous" ? "reply id ambiguous" : "reply id not found", { re: ref });
    return false;
  }

  function showReplied(ctx: CaseyContext, sessionId: string): void {
    replied.add(sessionId);
    setStatus(ctx, CHIP_REPLIED);
    refreshWidget(ctx);
  }

  /** Widget `casey`: pending requests (max 6 lines), cleared when none are pending. */
  function refreshWidget(ctx: CaseyContext): void {
    const id = ctx.sessionManager.getSessionId();
    setWidget(ctx, widgetLines(seqs.requests(id), seqs.pendingIds(id)));
  }

  /** Delivery results from the sender: history, widget and (rarely) one error toast. */
  function onOutcome(event: CaseyEvent, outcome: DeliveryOutcome): void {
    try {
      const id = event.session.piId;
      const reqId = event.type === "casey.request" ? event.request?.id : undefined;
      if (outcome === "delivered") {
        seqs.setLastStatus(id, event.seq, "delivered");
        if (reqId && seqs.requests(id).find((r) => r.id === reqId)?.status === "failed") seqs.setRequestStatus(id, reqId, "sent");
      } else {
        seqs.setLastStatus(id, event.seq, "failed");
        if (reqId) seqs.setRequestStatus(id, reqId, "failed");
      }
      const ctx = lastCtx;
      if (!ctx) return;
      if (reqId && ctx.sessionManager.getSessionId() === id) refreshWidget(ctx);
      if (outcome !== "delivered" && ctx.hasUI && clock() - lastToastAt >= TOAST_INTERVAL_MS) {
        lastToastAt = clock();
        const why = outcome === "rejected" ? "the webhook rejected it" : "retries exhausted";
        notify(ctx, `Casey: could not send ${event.type} #${event.seq}: ${why}`, "error");
      }
    } catch (err) {
      log.warn("outcome handling failed", { error: (err as Error).message });
    }
  }

  const makeSender =
    deps.makeSender ??
    ((sessionId: string, cb?: (event: CaseyEvent, outcome: DeliveryOutcome) => void) =>
      createSender({
        config,
        secret,
        dir: join(deps.baseDir, "outbox"),
        outboxName: `${safeName(sessionId)}.jsonl`,
        log,
        onOutcome: cb,
      }));

  function run(sessionId: string): Run {
    let r = runs.get(sessionId);
    if (!r) {
      r = { sender: makeSender(sessionId, onOutcome), outcome: null, text: null, error: null };
      r.sender.start();
      runs.set(sessionId, r);
    }
    return r;
  }

  function sessionInfo(ctx: CaseyContext) {
    const sm = ctx.sessionManager;
    return {
      piId: sm.getSessionId(),
      file: sm.getSessionFile() ?? null,
      title: sm.getSessionName() || basename(ctx.cwd) || ctx.cwd,
      cwd: ctx.cwd,
    };
  }

  function emit(
    ctx: CaseyContext,
    type: EventType,
    state: SessionState,
    extra: {
      turns?: number;
      outcome?: Outcome;
      excerpt?: string | null;
      prompt?: { kind: string; title: string };
      request?: CaseyRequest;
    } = {},
  ): void {
    const session = sessionInfo(ctx);
    if (type !== "casey.request" && isPaused(deps.baseDir)) {
      if (!pausedLogged.has(session.piId)) {
        pausedLogged.add(session.piId);
        log.info("paused: automatic events are not sent", { session: session.piId });
      }
      return;
    }
    const r = run(session.piId);
    const event = buildEvent({
      seq: seqs.next(session.piId),
      host: config.host,
      type,
      session,
      state,
      ...extra,
      turns: extra.turns ?? seqs.turns(session.piId),
    });
    seqs.setLastEvent(session.piId, { type, seq: event.seq, at: new Date(clock()).toISOString(), status: "queued" });
    r.sender.enqueue(event);
  }

  function runSubcommand(sub: Subcommand, ctx: CaseyContext): void {
    const sessionId = ctx.sessionManager.getSessionId();
    if (sub === "status") {
      const info = pauseInfo(deps.baseDir);
      return notify(
        ctx,
        formatStatus({
          active,
          issue: loadedIssue,
          paused: info !== null,
          pausedSince: info?.since,
          pending: seqs.pendingCount(sessionId),
          last: seqs.lastEvent(sessionId),
        }),
        "info",
      );
    }
    if (sub === "list") return notify(ctx, formatList(seqs.requests(sessionId)), "info");
    if (sub === "pause") {
      const changed = setPaused(deps.baseDir, sessionId, new Date(clock()));
      if (!changed && !isPaused(deps.baseDir)) return notify(ctx, "Casey: could not write the pause file.", "warning");
      return notify(
        ctx,
        changed
          ? "Casey paused in all sessions: automatic events are not sent (/casey <text> still works)."
          : "Casey was already paused.",
        "info",
      );
    }
    const removed = resume(deps.baseDir);
    if (!removed && isPaused(deps.baseDir)) return notify(ctx, "Casey: could not resume: could not delete the pause file.", "warning");
    pausedLogged.clear();
    notify(ctx, removed ? "Casey resumed in all sessions." : "Casey was not paused.", "info");
  }

  const loadedIssue = deps.loaded.issues[0] ?? null;

  /** Wraps a handler so an exception is logged and swallowed (never reaches the agent). */
  function guard<A extends unknown[], R>(name: string, fn: (...args: A) => R, fallback: R) {
    return (...args: A): R => {
      try {
        return fn(...args);
      } catch (err) {
        log.error("handler failed", { handler: name, error: (err as Error).message });
        return fallback;
      }
    };
  }

  return {
    sessionStart: guard(
      "session_start",
      (_event: { reason?: string }, ctx: CaseyContext) => {
        setStatus(ctx, undefined);
        setWidget(ctx, undefined);
        if (!active) return;
        lastCtx = ctx;
        const sessionId = ctx.sessionManager.getSessionId();
        const chip = pendingChip(seqs.pendingCount(sessionId));
        if (chip) setStatus(ctx, chip);
        refreshWidget(ctx);
        run(sessionId);
        try {
          sweepRetention({ baseDir: deps.baseDir, currentSessionId: sessionId, now: deps.now });
        } catch (err) {
          log.warn("retention cleanup failed", { error: (err as Error).message });
        }
        if (config.events.started) emit(ctx, "session.started", "idle");
      },
      undefined,
    ),

    /** A new run started: a pending debounced settled would report a stale "idle". */
    agentStart: guard(
      "agent_start",
      (_event: unknown, ctx: CaseyContext) => {
        if (!active) return;
        debouncer.cancel(ctx.sessionManager.getSessionId());
      },
      undefined,
    ),

    agentEnd: guard(
      "agent_end",
      (event: { messages: unknown }, ctx: CaseyContext) => {
        if (!active) return;
        const last = lastAssistant(event.messages);
        if (!last) return;
        const r = run(ctx.sessionManager.getSessionId());
        r.text = last.text;
        r.error = last.error;
      },
      undefined,
    ),

    /** Records the outcome only; returning undefined never requests a continuation. */
    agentBeforeSettle: guard(
      "agent_before_settle",
      (event: { outcome: Outcome }, ctx: CaseyContext): undefined => {
        if (!active) return undefined;
        const r = run(ctx.sessionManager.getSessionId());
        seqs.addTurn(ctx.sessionManager.getSessionId());
        r.outcome = event.outcome;
        return undefined;
      },
      undefined,
    ),

    agentSettled: guard(
      "agent_settled",
      (event: { aborted: boolean }, ctx: CaseyContext) => {
        if (!active) return;
        const sessionId = ctx.sessionManager.getSessionId();
        const r = run(sessionId);
        const outcome: Outcome = event.aborted ? "aborted" : (r.outcome ?? "completed");
        const text = r.text;
        const error = r.error;
        r.outcome = null;
        r.text = null;
        r.error = null;

        if (outcome === "error") {
          debouncer.cancel(sessionId);
          if (config.events.error) {
            emit(ctx, "session.error", "error", {
              outcome,
              excerpt: makeExcerpt(error ?? text, config.excerpt, ctx.cwd),
            });
          }
          return;
        }
        if (!config.events.settled) return;
        const excerpt = makeExcerpt(text, config.excerpt, ctx.cwd);
        const turns = seqs.turns(sessionId);
        debouncer.schedule(sessionId, config.debounceSeconds * 1000, () => {
          try {
            emit(ctx, "session.settled", "idle", { outcome, excerpt, turns });
          } catch (err) {
            log.error("settled emit failed", { error: (err as Error).message });
          }
        });
      },
      undefined,
    ),

    uiPromptStart: guard(
      "ui_prompt_start",
      (event: { kind: string; title?: string }, ctx: CaseyContext) => {
        if (!active || !config.events.waiting) return;
        emit(ctx, "session.waiting", "waiting", { prompt: { kind: event.kind, title: event.title || event.kind } });
      },
      undefined,
    ),

    uiPromptEnd: guard(
      "ui_prompt_end",
      (_event: { kind: string; title?: string }, ctx: CaseyContext) => {
        if (!active || !config.events.resumed) return;
        emit(ctx, "session.resumed", "working");
      },
      undefined,
    ),

    /** Argument completions for `/casey` (the four English subcommand keywords). */
    completions: guard("completions", (prefix: string) => completions(prefix), null as ReturnType<typeof completions>),

    /** `/casey <text>`: enqueues a casey.request; synchronous, never awaits the network, never throws. */
    command: guard(
      "casey_command",
      (args: string, ctx: CaseyContext): void => {
        const text = (args ?? "").trim();
        if (!text) return notify(ctx, "Usage: /casey <text>", "warning");
        lastCtx = ctx;
        const sub = parseSubcommand(text);
        const alias = deprecatedAlias(text);
        if (alias) log.warn("deprecated alias used", { alias: `/casey ${alias}` });
        if (sub) return runSubcommand(sub, ctx);
        if (!active) {
          return notify(ctx, "Casey is unavailable (disabled or not configured); nothing was sent.", "warning");
        }
        const sessionId = ctx.sessionManager.getSessionId();
        const state: SessionState = ctx.isIdle?.() === false ? "working" : "idle";
        const session = sessionInfo(ctx);
        const request: CaseyRequest = {
          id: randomUUID(),
          text: requestText(text, ctx.cwd),
          context: {
            cwd: ctx.cwd,
            title: buildEvent({ seq: 0, host: config.host, type: "casey.request", session, state }).session.title,
            state,
            messages: buildContextMessages(ctx.sessionManager.getBranch?.(), ctx.cwd),
          },
        };
        seqs.addRequest(sessionId, {
          id: request.id,
          text: request.text.slice(0, REQUEST_TEXT_SHOWN),
          at: new Date(clock()).toISOString(),
          status: "sent",
        });
        emit(ctx, "casey.request", state, { request });
        replied.delete(sessionId);
        const n = seqs.addPending(sessionId, request.id);
        try {
          setStatus(ctx, pendingChip(n));
          refreshWidget(ctx);
          notify(ctx, `Sent to Casey (${request.id.slice(0, 8)})`, "info");
        } catch (err) {
          log.warn("ui update failed", { error: (err as Error).message });
        }
      },
      undefined,
    ),

    /** `input` handler: only observes. A `[Casey]` message from RPC means Casey answered. */
    input: guard(
      "input",
      (event: { text: string; source: string }, ctx: CaseyContext): { action: "continue" } => {
        if (!active) return { action: "continue" };
        const sessionId = ctx.sessionManager.getSessionId();
        if (event.source === "rpc" && typeof event.text === "string" && PREFIX_WORD.test(event.text)) {
          lastCtx = ctx;
          const ref = replyRef(event.text);
          if (ref === null) seqs.respondPending(sessionId);
          if (ref === null || markReply(sessionId, ref)) showReplied(ctx, sessionId);
        } else if (replied.delete(sessionId)) {
          setStatus(ctx, pendingChip(seqs.pendingCount(sessionId)));
        }
        return { action: "continue" };
      },
      { action: "continue" } as { action: "continue" },
    ),

    /** `/casey-note <text>` (and its deprecated alias `/casey-nota`): a note card in the chat, without an LLM turn. */
    caseyNote: guard(
      "casey_note",
      (args: string, ctx: CaseyContext, send: SendMessage): void => {
        const text = (args ?? "").trim();
        if (!text) return notify(ctx, "Usage: /casey-note <text>", "warning");
        const content = PREFIX_WORD.test(text) ? text : `${CASEY_PREFIX} ${text}`;
        const r = send({ customType: "casey.note", content, display: true }, { triggerTurn: false });
        if (r && typeof (r as Promise<unknown>).catch === "function") {
          (r as Promise<unknown>).catch((err: Error) => log.error("casey-note failed", { error: err.message }));
        }
        // Only a note that names a request answers it; plain notes leave pending requests alone.
        const ref = replyRef(content);
        if (active && ref !== null) {
          const sessionId = ctx.sessionManager.getSessionId();
          if (markReply(sessionId, ref)) showReplied(ctx, sessionId);
        }
      },
      undefined,
    ),

    /** Sends pending debounced events and flushes for at most 1 s; never blocks the close longer. */
    async sessionShutdown(_event: { reason?: string }, _ctx: CaseyContext): Promise<void> {
      try {
        debouncer.flushAll();
        const senders = [...runs.values()].map((r) => r.sender);
        await Promise.all(senders.map((s) => s.flush(SHUTDOWN_FLUSH_MS)));
        for (const s of senders) s.stop();
        runs.clear();
      } catch (err) {
        log.error("handler failed", { handler: "session_shutdown", error: (err as Error).message });
      }
    },
  };
}
