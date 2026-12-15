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
];

// Sensitive key/value pairs in any case, with "=" or ":" and optional spaces. An optional
// Bearer/Basic scheme word is kept. Two steps keep it linear and stop a non-sensitive pair from
// swallowing a sensitive one that follows ("user=bob&password=x", "?access_token=x", "note:password=x"):
//  1. PAIR_KEY matches only a key token plus separator (lookbehind: one attempt per token);
//     whether the key is sensitive is decided with SENSITIVE_KEY, not inside the regex;
//  2. only for a sensitive key is the value consumed (PAIR_VALUE, sticky). A non-sensitive key
//     leaves its value in the text, so scanning resumes right after the separator.
const PAIR_KEY = /(?<![\w.-])([\w.-]+(?: key)?)(["']?[ \t]*[=:][ \t]*(?:(?:bearer|basic)[ \t]+)?)/gi;
const PAIR_VALUE = /"[^"\r\n]*"|'[^'\r\n]*'|[^\s"',;]+/y;

function redactPairs(text: string): string {
  let out = "";
  let last = 0;
  PAIR_KEY.lastIndex = 0;
  for (let m = PAIR_KEY.exec(text); m; m = PAIR_KEY.exec(text)) {
    if (!SENSITIVE_KEY.test(m[1] ?? "")) continue;
    PAIR_VALUE.lastIndex = PAIR_KEY.lastIndex;
    if (!PAIR_VALUE.exec(text)) continue;
    out += `${text.slice(last, m.index)}${m[1]}${m[2]}${REDACTED}`;
    last = PAIR_VALUE.lastIndex;
    PAIR_KEY.lastIndex = last;
  }
  return out + text.slice(last);
}

export function redact(text: string): string {
  let out = text;
  for (const rule of RULES) {
    out =
      typeof rule.replace === "string"
        ? out.replace(rule.pattern, rule.replace)
        : out.replace(rule.pattern, rule.replace as (substring: string, ...args: string[]) => string);
  }
  return redactPairs(out);
}
