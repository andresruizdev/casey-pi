/**
 * Webhook authenticity: HMAC-SHA256(secret, timestamp + "." + body).
 * The secret is only used as the HMAC key; it is never placed in headers or logs.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const MAX_SIGNATURE_AGE_SECONDS = 300;

export type CaseyHeaders = Record<string, string>;

export function sign(secret: string, timestamp: string, body: string): string {
  return `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
}

export function signedHeaders(secret: string, eventId: string, body: string, nowMs = Date.now()): CaseyHeaders {
  const timestamp = String(Math.floor(nowMs / 1000));
  return {
    "Content-Type": "application/json",
    "X-Casey-Timestamp": timestamp,
    "X-Casey-Event-Id": eventId,
    "X-Casey-Signature": sign(secret, timestamp, body),
  };
}

export type VerifyResult = { ok: true } | { ok: false; reason: "missing-headers" | "stale" | "bad-signature" };

/** Receiver-side check, used by the local test receiver and documented for the gateway. */
export function verify(
  secret: string,
  headers: Record<string, string | undefined>,
  body: string,
  nowMs = Date.now(),
  maxAgeSeconds = MAX_SIGNATURE_AGE_SECONDS,
): VerifyResult {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const timestamp = lower["x-casey-timestamp"];
  const signature = lower["x-casey-signature"];
  if (!timestamp || !signature) return { ok: false, reason: "missing-headers" };

  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(nowMs / 1000 - ts) > maxAgeSeconds) return { ok: false, reason: "stale" };

  const expected = Buffer.from(sign(secret, timestamp, body));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    return { ok: false, reason: "bad-signature" };
  }
  return { ok: true };
}
