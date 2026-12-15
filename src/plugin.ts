/**
 * Session event handling, independent of the pi runtime so it can be tested
 * with plain objects. Every handler only records state or enqueues an event:
 * it never awaits the network and never throws into the agent.
 */
import { basename, join } from "node:path";
import type { LoadedConfig } from "./config.ts";
import type { Logger } from "./log.ts";
import { buildEvent, makeExcerpt, type EventType, type Outcome, type SessionState } from "./payload.ts";
import { sweepRetention } from "./retention.ts";
import { createSender, Debouncer, type Sender } from "./sender.ts";
import { safeName, SeqStore } from "./state.ts";
import { setStatus, type UiContext } from "./ui.ts";

export interface CaseyContext extends UiContext {
  cwd: string;
  sessionManager: {
    getSessionId(): string;
    getSessionFile(): string | undefined;
    getSessionName(): string | undefined;
  };
}

export interface CaseyDeps {
  loaded: LoadedConfig;
  /** <agentDir>/casey */
  baseDir: string;
  log: Logger;
  makeSender?: (sessionId: string) => Sender;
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

  const makeSender =
    deps.makeSender ??
    ((sessionId: string) =>
      createSender({
        config,
        secret,
        dir: join(deps.baseDir, "outbox"),
        outboxName: `${safeName(sessionId)}.jsonl`,
        log,
      }));

  function run(sessionId: string): Run {
    let r = runs.get(sessionId);
    if (!r) {
      r = { sender: makeSender(sessionId), outcome: null, text: null, error: null };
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
    extra: { turns?: number; outcome?: Outcome; excerpt?: string | null; prompt?: { kind: string; title: string } } = {},
  ): void {
    const session = sessionInfo(ctx);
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
    r.sender.enqueue(event);
  }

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
        if (!active) return;
        const sessionId = ctx.sessionManager.getSessionId();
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
