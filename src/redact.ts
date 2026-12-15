/**
 * Secret redaction for anything that leaves the session (webhook excerpt,
 * prompt titles) or reaches the local log.
 */

export const REDACTED = "[REDACTED]";

interface Rule {
  pattern: RegExp;
  replace: string;
}

const RULES: Rule[] = [
  // Private key blocks; a truncated block (no END line) is redacted to the end.
  {
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
    replace: REDACTED,
  },
  // Anthropic / OpenAI style keys.
  { pattern: /\bsk-(?:ant-)?[A-Za-z0-9_-]{16,}/g, replace: REDACTED },
  // GitHub tokens (classic and fine-grained).
  { pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}/g, replace: REDACTED },
  { pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}/g, replace: REDACTED },
  // AWS access key ids.
  { pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, replace: REDACTED },
  // Bearer tokens: keep the scheme, hide the credential.
  { pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/g, replace: `Bearer ${REDACTED}` },
  // .env style assignments: KEY=value at line start (optionally exported).
  // Whitespace that cannot cross a line: \s would span newlines and rescan runs (quadratic),
  // while [ \t] alone would miss NBSP, \f, \v and other Unicode spaces.
  {
    pattern: /^([^\S\r\n\u2028\u2029]*(?:export[^\S\r\n\u2028\u2029]+)?[A-Z][A-Z0-9_]*=)\S.*$/gm,
    replace: `$1${REDACTED}`,
  },
];

export function redact(text: string): string {
  let out = text;
  for (const rule of RULES) out = out.replace(rule.pattern, rule.replace);
  return out;
}
