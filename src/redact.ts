/**
 * Secret redaction for anything that leaves the session (webhook excerpt,
 * prompt titles) or reaches the local log.
 */

export const REDACTED = "[REDACTED]";

/** Key names whose values are secrets; "auth(?!ors?\b|ority)" skips author(s)/authority. */
const SENSITIVE_KEY = /password|passwd|pwd|secret|token|api[ _-]?key|access[ _-]?key|private[ _-]?key|auth(?!ors?\b|ority)/i;

interface Rule {
  pattern: RegExp;
  replace: string | ((match: string, ...groups: string[]) => string);
}

const RULES: Rule[] = [
  // Private key blocks; a truncated block (no END line) is redacted to the end.
  {
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/g,
    replace: REDACTED,
  },
  // Anthropic / OpenAI style keys.
  { pattern: /\bsk-(?:ant-)?[A-Za-z0-9_-]{16,}/g, replace: REDACTED },
  // GitHub tokens (classic and fine-grained).
  { pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}/g, replace: REDACTED },
  { pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}/g, replace: REDACTED },
  // AWS access key ids.
  { pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, replace: REDACTED },
  // Slack and Google API keys.
  { pattern: /(?<![A-Za-z0-9])xox[abprs]-[A-Za-z0-9-]{10,}/g, replace: REDACTED },
  { pattern: /(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{35}/g, replace: REDACTED },
  // Credentials in URLs: keep scheme, user and host, hide the password.
  // The lookbehind keeps the scheme scan from restarting inside a token (quadratic).
  {
    pattern: /(?<![A-Za-z0-9+.-])([A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+@/g,
    replace: `$1${REDACTED}@`,
  },
  // Bearer tokens in any case: keep the scheme word, hide the credential. Plain words
  // ("bearer of news") stay: the token needs a digit, a symbol or 20+ letters.
  {
    pattern: /\b(bearer)\s+(?=[A-Za-z0-9._~+/=-]*(?:[0-9._~+/=-]|[A-Za-z]{20}))[A-Za-z0-9._~+/=-]{6,}/gi,
    replace: `$1 ${REDACTED}`,
  },
  // .env style assignments: KEY=value at line start (optionally exported).
  // Whitespace that cannot cross a line: \s would span newlines and rescan runs (quadratic),
  // while [ \t] alone would miss NBSP, \f, \v and other Unicode spaces.
  {
    // Markdown quote/list markers ("- ", "* ", "> ") may precede the assignment.
    pattern:
      /^([^\S\r\n\u2028\u2029]*(?:[-*>][^\S\r\n\u2028\u2029]+)*(?:export[^\S\r\n\u2028\u2029]+)?[A-Z][A-Z0-9_]*=)\S.*$/gm,
    replace: `$1${REDACTED}`,
  },
  // Sensitive key/value pairs in any case, with "=" or ":" and optional spaces.
  // The regex only takes a whole key token (lookbehind: one attempt per token, so linear);
  // whether the key is sensitive is decided afterwards by SENSITIVE_KEY. Searching for the
  // keyword inside the regex backtracked through every occurrence (quadratic on "tokentoken...").
  // An optional Bearer/Basic scheme word is kept.
  {
    pattern:
      /(?<![\w.-])([\w.-]+(?: key)?)(["']?[ \t]*[=:][ \t]*(?:(?:bearer|basic)[ \t]+)?)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s"',;]+)/gi,
    replace: (match, key, sep) => (SENSITIVE_KEY.test(key) ? `${key}${sep}${REDACTED}` : match),
  },
];

export function redact(text: string): string {
  let out = text;
  for (const rule of RULES) {
    out =
      typeof rule.replace === "string"
        ? out.replace(rule.pattern, rule.replace)
        : out.replace(rule.pattern, rule.replace as (substring: string, ...args: string[]) => string);
  }
  return out;
}
