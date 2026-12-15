/**
 * Configuration: <agentDir>/casey.json (expected mode 0600) overridden by
 * CASEY_* environment variables. The webhook secret is returned separately
 * so the config object can be logged safely.
 */
import { readFileSync, statSync } from "node:fs";
import { hostname, homedir } from "node:os";
import { isAbsolute, join } from "node:path";

export interface CaseyConfig {
  enabled: boolean;
  host: string;
  webhookUrl: string | null;
  secretFile: string | null;
  events: { settled: boolean; waiting: boolean; error: boolean; started: boolean; resumed: boolean };
  excerpt: { enabled: boolean; maxChars: number; redact: boolean };
  debounceSeconds: number;
  rateLimit: { perMinute: number; perSessionPerMinute: number };
  retry: { maxAttempts: number; baseMs: number; maxMs: number };
  outbox: { maxItems: number };
  timeoutMs: number;
  dryRun: boolean;
}

export interface LoadedConfig {
  config: CaseyConfig;
  secret: string | null;
  /** True when events can actually be delivered (or printed, in dryRun). */
  sendable: boolean;
  issues: string[];
}

export const CONFIG_FILE = "casey.json";

export const DEFAULTS: CaseyConfig = {
  enabled: true,
  host: hostname(),
  webhookUrl: null,
  secretFile: null,
  events: { settled: true, waiting: true, error: true, started: false, resumed: false },
  excerpt: { enabled: true, maxChars: 300, redact: true },
  debounceSeconds: 20,
  rateLimit: { perMinute: 10, perSessionPerMinute: 4 },
  retry: { maxAttempts: 5, baseMs: 1000, maxMs: 60000 },
  outbox: { maxItems: 200 },
  timeoutMs: 5000,
  dryRun: false,
};

type Env = Record<string, string | undefined>;
type Raw = Record<string, unknown>;

const isObject = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);

/** Documented upper bounds (keeps timers and AbortSignal.timeout inside their valid ranges). */
export const MAX = {
  timeoutMs: 60_000,
  debounceSeconds: 3600,
  maxChars: 2000,
  maxItems: 10_000,
  rateLimit: 1000,
  maxAttempts: 100,
  retryMs: 3_600_000,
} as const;

/**
 * Booleans fail closed: an invalid value yields `closed` (false, except for
 * settings where "on" is the safe state, such as excerpt.redact).
 */
function bool(raw: unknown, fallback: boolean, name: string, issues: string[], closed = false): boolean {
  if (raw === undefined) return fallback;
  if (typeof raw === "boolean") return raw;
  issues.push(`${name} must be a boolean; using ${closed}`);
  return closed;
}

function num(raw: unknown, fallback: number, name: string, issues: string[], min = 0, max = Infinity): number {
  if (raw === undefined) return fallback;
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= min && raw <= max) return raw;
  const range = max === Infinity ? `>= ${min}` : `between ${min} and ${max}`;
  issues.push(`${name} must be a number ${range}; using ${fallback}`);
  return fallback;
}

function str(raw: unknown, fallback: string | null, name: string, issues: string[]): string | null {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw === "string" && raw.trim()) return raw.trim();
  issues.push(`${name} must be a non-empty string`);
  return fallback;
}

function group<T extends Record<string, boolean | number>>(
  raw: unknown,
  defaults: T,
  name: string,
  issues: string[],
  min = 0,
  max: Partial<Record<keyof T & string, number>> = {},
  closed: Partial<Record<keyof T & string, boolean>> = {},
): T {
  const src = isObject(raw) ? raw : {};
  if (raw !== undefined && !isObject(raw)) issues.push(`${name} must be an object`);
  const out = { ...defaults };
  for (const key of Object.keys(defaults) as (keyof T & string)[]) {
    const d = defaults[key];
    out[key] = (typeof d === "boolean"
      ? bool(src[key], d, `${name}.${key}`, issues, closed[key] ?? false)
      : num(src[key], d as number, `${name}.${key}`, issues, min, max[key])) as T[typeof key];
  }
  return out;
}

function envBool(value: string | undefined): boolean | undefined {
  if (value === undefined || value === "") return undefined;
  return !/^(0|false|no|off)$/i.test(value.trim());
}

function expandHome(path: string): string {
  return path === "~" || path.startsWith("~/") ? join(homedir(), path.slice(1)) : path;
}

function readRaw(file: string, issues: string[]): { raw: Raw; broken: boolean } {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { raw: {}, broken: false };
    issues.push(`${CONFIG_FILE} unreadable: ${(err as Error).message}`);
    return { raw: {}, broken: true };
  }
  try {
    if ((statSync(file).mode & 0o077) !== 0) issues.push(`${CONFIG_FILE} should have permissions 0600`);
    const parsed: unknown = JSON.parse(text);
    if (!isObject(parsed)) throw new Error("top level must be an object");
    return { raw: parsed, broken: false };
  } catch (err) {
    issues.push(`${CONFIG_FILE} is invalid: ${(err as Error).message}; Casey is disabled`);
    return { raw: {}, broken: true };
  }
}

/** Agent directory: PI_CODING_AGENT_DIR (with ~ expanded), else ~/.pi/agent. */
export function resolveAgentDir(env: Env = process.env): string {
  const dir = env.PI_CODING_AGENT_DIR?.trim();
  return dir ? expandHome(dir) : join(homedir(), ".pi", "agent");
}

export function loadConfig(opts: { agentDir: string; env?: Env }): LoadedConfig {
  const env = opts.env ?? process.env;
  const issues: string[] = [];
  const { raw, broken } = readRaw(join(opts.agentDir, CONFIG_FILE), issues);

  const config: CaseyConfig = {
    enabled: broken ? false : bool(raw.enabled, DEFAULTS.enabled, "enabled", issues, false),
    host: str(raw.host, DEFAULTS.host, "host", issues) ?? DEFAULTS.host,
    webhookUrl: str(raw.webhookUrl, null, "webhookUrl", issues),
    secretFile: str(raw.secretFile, null, "secretFile", issues),
    events: group(raw.events, DEFAULTS.events, "events", issues),
    excerpt: group(raw.excerpt, DEFAULTS.excerpt, "excerpt", issues, 0, { maxChars: MAX.maxChars }, { redact: true }),
    debounceSeconds: num(raw.debounceSeconds, DEFAULTS.debounceSeconds, "debounceSeconds", issues, 0, MAX.debounceSeconds),
    rateLimit: group(raw.rateLimit, DEFAULTS.rateLimit, "rateLimit", issues, 1, {
      perMinute: MAX.rateLimit,
      perSessionPerMinute: MAX.rateLimit,
    }),
    retry: group(raw.retry, DEFAULTS.retry, "retry", issues, 1, {
      maxAttempts: MAX.maxAttempts,
      baseMs: MAX.retryMs,
      maxMs: MAX.retryMs,
    }),
    outbox: group(raw.outbox, DEFAULTS.outbox, "outbox", issues, 1, { maxItems: MAX.maxItems }),
    timeoutMs: num(raw.timeoutMs, DEFAULTS.timeoutMs, "timeoutMs", issues, 1, MAX.timeoutMs),
    // An invalid dryRun fails closed to true: never send real traffic by mistake.
    dryRun: bool(raw.dryRun, DEFAULTS.dryRun, "dryRun", issues, true),
  };
  if (config.retry.baseMs > config.retry.maxMs) {
    issues.push(`retry.baseMs must not exceed retry.maxMs; using ${config.retry.maxMs}`);
    config.retry.baseMs = config.retry.maxMs;
  }

  const enabled = envBool(env.CASEY_ENABLED);
  if (enabled !== undefined && !broken) config.enabled = enabled;
  const dryRun = envBool(env.CASEY_DRY_RUN);
  if (dryRun !== undefined) config.dryRun = dryRun;
  if (env.CASEY_WEBHOOK_URL?.trim()) config.webhookUrl = env.CASEY_WEBHOOK_URL.trim();
  if (env.CASEY_HOST?.trim()) config.host = env.CASEY_HOST.trim();

  let secret: string | null = env.CASEY_WEBHOOK_SECRET?.trim() || null;
  if (!secret && config.secretFile) {
    try {
      const expanded = expandHome(config.secretFile);
      const secretPath = isAbsolute(expanded) ? expanded : join(opts.agentDir, expanded);
      secret = readFileSync(secretPath, "utf8").trim() || null;
      if (!secret) issues.push("secretFile is empty");
      if ((statSync(secretPath).mode & 0o077) !== 0) issues.push("secretFile should have permissions 0600");
    } catch (err) {
      issues.push(`secretFile unreadable: ${(err as NodeJS.ErrnoException).code ?? "error"}`);
    }
  }

  let sendable = config.enabled;
  if (sendable && !config.dryRun) {
    if (!config.webhookUrl) {
      issues.push("webhookUrl is not configured");
      sendable = false;
    } else {
      let protocol = "";
      try {
        protocol = new URL(config.webhookUrl).protocol;
      } catch {
        protocol = "invalid";
      }
      if (protocol !== "https:") {
        issues.push("webhookUrl must be an https URL");
        sendable = false;
      }
    }
    if (!secret) {
      issues.push("webhook secret is missing (set secretFile or CASEY_WEBHOOK_SECRET)");
      sendable = false;
    }
  }

  return { config, secret, sendable, issues };
}
