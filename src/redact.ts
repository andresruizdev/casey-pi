/**
 * Secret redaction for anything that leaves the session (webhook excerpt,
 * prompt titles) or reaches the local log.
 */

export const REDACTED = "[REDACTED]";

/**
 * Key names whose values are secrets; "auth(?!ors?\b|ority)" skips author(s)/authority and
 * the lookarounds around "pass" keep it to the word (DB_PASS, passphrase) but not passed/compass.
 */
const SENSITIVE_KEY =
  /password|passwd|pwd|secret|token|credential|api[ _-]?key|access[ _-]?key|private[ _-]?key|auth(?!ors?\b|ority)|(?<![a-z])pass(?:phrase)?(?![a-z])/i;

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
  // JWTs (header and payload start with eyJ; the signature may be empty), Stripe secret/restricted
  // keys, npm and GitLab tokens. Each is anchored once with a lookbehind, so it scans linearly.
  { pattern: /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]*\.eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]*/g, replace: REDACTED },
  { pattern: /(?<![A-Za-z0-9])[sr]k_(?:live|test)_[A-Za-z0-9]{10,}/g, replace: REDACTED },
  { pattern: /(?<![A-Za-z0-9])npm_[A-Za-z0-9]{36,}/g, replace: REDACTED },
  { pattern: /(?<![A-Za-z0-9])glpat-[A-Za-z0-9_-]{20,}/g, replace: REDACTED },
  // AWS access key ids.
  { pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, replace: REDACTED },
  // Slack and Google API keys.
  { pattern: /(?<![A-Za-z0-9])xox[abprs]-[A-Za-z0-9-]{10,}/g, replace: REDACTED },
  { pattern: /(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{35}/g, replace: REDACTED },
  // Credentials in URLs: keep scheme, user and host, hide the password (everything up to the last
  // "@" of the token, so passwords containing "@" or "/" are covered) or a token-like userinfo
  // without password. The lookbehind keeps the scheme scan from restarting inside a token (quadratic).
  {
    pattern: /(?<![A-Za-z0-9+.-])([A-Za-z][A-Za-z0-9+.-]*:\/\/)(?:([^\s:/@]+:)(\S*)|([\w.~%+-]{16,})@)/g,
    replace: (match, scheme = "", user = "", rest = "") => {
      if (!user) return `${scheme}${REDACTED}@`;
      const at = rest.lastIndexOf("@");
      // No "@": not userinfo. Digits then "/": a port (host:443/@scope/pkg), not a password.
      if (at < 0 || /^\d+(?:\/|$)/.test(rest)) return match;
      return `${scheme}${user}${REDACTED}${rest.slice(at)}`;
    },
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
// Quoted values end at the matching unescaped quote (backslash escapes, doubled quotes); an
// unterminated one runs to the end of the line. Unquoted values run to the next whitespace.
const PAIR_VALUE = /"(?:[^"\\\r\n\u2028\u2029]|\\.|"")*"?|'(?:[^'\\\r\n\u2028\u2029]|\\.|'')*'?|\S+/y;
// CLI flag followed by its value: "--password x". One attempt per flag token (lookbehind).
const FLAG = /(?<![\w-])(--[\w-]+)([ \t]+)/g;

function redactFlags(text: string): string {
  let out = "";
  let last = 0;
  FLAG.lastIndex = 0;
  for (let m = FLAG.exec(text); m; m = FLAG.exec(text)) {
    if (!SENSITIVE_KEY.test(m[1] ?? "") || text[FLAG.lastIndex] === "-") continue;
    PAIR_VALUE.lastIndex = FLAG.lastIndex;
    if (!PAIR_VALUE.exec(text)) continue;
    out += `${text.slice(last, FLAG.lastIndex)}${REDACTED}`;
    last = PAIR_VALUE.lastIndex;
    FLAG.lastIndex = last;
  }
  return out + text.slice(last);
}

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
  return redactPairs(redactFlags(out));
}
