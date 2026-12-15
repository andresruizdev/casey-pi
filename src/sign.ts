/**
 * Webhook authenticity: HMAC-SHA256(secret, timestamp + "." + body), sent as
 * `X-Casey-Signature: t=<unix seconds>,v1=<hex>` (Stripe style). The secret is
 * only used as the HMAC key; it is never placed in headers or logs.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const MAX_SIGNATURE_AGE_SECONDS = 300;

export type CaseyHeaders = Record<string, string>;

function digest(secret: string, timestamp: string, body: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
}

/** Value of the X-Casey-Signature header: `t=<timestamp>,v1=<hex>`. */
export function sign(secret: string, timestamp: string, body: string): string {
  return `t=${timestamp},v1=${digest(secret, timestamp, body)}`;
}

export function signedHeaders(secret: string, eventId: string, body: string, nowMs = Date.now()): CaseyHeaders {
  const timestamp = String(Math.floor(nowMs / 1000));
  return {
    "Content-Type": "application/json",
    // Kept for receivers that log it; the signed timestamp is the `t` in X-Casey-Signature.
    "X-Casey-Timestamp": timestamp,
    "X-Casey-Event-Id": eventId,
    "X-Casey-Signature": sign(secret, timestamp, body),
  };
}

/** Parses `t=<seconds>,v1=<hex>` (any order, optional spaces); null when t or v1 is missing. */
export function parseSignature(header: string): { t: string; v1: string } | null {
  let t: string | undefined;
  let v1: string | undefined;
  for (const part of header.split(",")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === "t" && t === undefined) t = value;
    else if (key === "v1" && v1 === undefined) v1 = value;
  }
  return t && v1 ? { t, v1 } : null;
}

export type VerifyResult = { ok: true } | { ok: false; reason: "missing-headers" | "stale" | "bad-signature" };

/**
 * Receiver-side check, used by the local test receiver and documented for the
 * gateway. The time window comes from the signed `t`, never from X-Casey-Timestamp.
 */
export function verify(
  secret: string,
  headers: Record<string, string | undefined>,
  body: string,
  nowMs = Date.now(),
  maxAgeSeconds = MAX_SIGNATURE_AGE_SECONDS,
): VerifyResult {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const parsed = parseSignature(lower["x-casey-signature"] ?? "");
  if (!parsed) return { ok: false, reason: "missing-headers" };

  const ts = Number(parsed.t);
  if (!/^\d+$/.test(parsed.t) || Math.abs(nowMs / 1000 - ts) > maxAgeSeconds) return { ok: false, reason: "stale" };

  const expected = Buffer.from(digest(secret, parsed.t, body));
  const given = Buffer.from(parsed.v1);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    return { ok: false, reason: "bad-signature" };
  }
  return { ok: true };
}
