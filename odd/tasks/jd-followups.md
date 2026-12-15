# Judgment Day follow-ups (develop 57cbdbe, non-severe rows)

Fixes the WARNING/SUGGESTION rows of the whole-repo Judgment Day on `develop` (severe rows already shipped in PR #3). Source: Engram `casey-pi/jd-develop-57cbdbe` and the judges' rows quoted below; the plugin spec is `odd/tasks/plugin-v0-1.md` (S1-S26 still apply, especially S4 never block the agent, S5 privacy and S24 linear-time redaction).

## Specs

- **S1 (privacy: URL credentials, JD-A-003/JD-B-004)** — "'postgres://user:p@ss@host/db' comes out as 'user:[REDACTED]@ss@host', which leaks the tail of the password. A password containing '/' (for example 'https://user:ab/cd@host') matches nothing." / "a token used as userinfo without a password (`https://tok3nvalue1234567890@host/x`) is untouched." The whole userinfo password (up to the last `@` before the host) is redacted; a long token used alone as userinfo is redacted.
- **S2 (privacy: key/value value boundaries, JD-B-004)** — "`password=abc;def123` becomes `password=[REDACTED];def123`, `password: abc,def` leaks `,def`, `Password: \"my pa\\\"ss word\"` leaks `ss word\"`, `pwd='it''s'` leaks `'s'`." Also: "`DB_PASS: x`, `passphrase: x`, `--password x`" pass verbatim.
- **S3 (privacy: token formats, JD-A-006/JD-B-004)** — "JWTs (eyJ...), Stripe sk_live_ keys, npm_ tokens and GitLab glpat- tokens" pass through unredacted.
- **S4 (privacy: path hiding, JD-B-008)** — "`cat /home/bob/my file.txt` becomes `[path] file.txt`, `/Users/bob/Library/Application Support/x` becomes `[path] Support/x`, single-component absolute paths such as `/opt` are kept, and `$HOME/work/notes`, `C:\\Users\\bob\\notes.txt` and `file:///opt/data/x` pass unchanged."
- **S5 (resilience: excerpt cut, JD-B-003)** — "`head.replace(/\\S+$/, \"\")` is quadratic in the longest non-whitespace run" (6.6 s with `excerpt.maxChars: 3000`).
- **S6 (config: upper bounds, JD-A-005)** — "If retry.maxMs or debounceSeconds*1000 exceeds 2^31-1, Node clamps setTimeout to 1 ms … If timeoutMs exceeds 4294967295, AbortSignal.timeout throws a RangeError on every attempt".
- **S7 (config: booleans fail closed, JD-B-005)** — "casey.json with `\"enabled\": \"false\"`, `\"excerpt\": {\"enabled\": \"false\"}` and `\"events\": {\"settled\": 0}` loads as enabled=true, excerpt.enabled=true, events.settled=true".
- **S8 (config: relative secretFile, JD-A-008)** — "A relative secretFile path is resolved against the process cwd, which is each session's project directory, not agentDir."
- **S9 (resilience: stop during flush, JD-B-009)** — "If stop() is called while a flush is awaiting, the restore overwrites it with false … the sender keeps sending after stop, contrary to S19."
- **S10 (rate limit is per process, JD-B-006)** — "the 'global' `rateLimit.perMinute` … is therefore a second per-session counter."
- **S11 (retention, JD-B-010)** — "Outbox and state files are created per session and never removed."
- **S12 (reference receiver, JD-A-004/JD-B-007)** — "The reference receiver deduplicates on the X-Casey-Event-Id header, which the HMAC does not cover." / "JSON.parse of the body at line 60 is also unguarded".
- **S13 (docs drift, JD-B-011)** — "README says casey.log 'rotates at 1 MiB, keeps 3 files', but the logger keeps the live file plus 3 backups."
- **S14 (tests hygiene, JD-A-007)** — "The tests create mkdtemp directories … and never remove them."

## Tasks

| ID | Specs | Route | Commit |
|----|-------|-------|--------|
| T1 Privacy batch (redact/payload) | S1-S5 | gentle-ai-worker (parallel) | 4b67425 ✓ |
| T2 Config/sender/plugin/receiver/test hygiene | S6-S12, S14 | gentle-ai-worker (parallel) | 5f2f6d6 ✓ |
| T3 README (privacy limits, config bounds, rate limit, retention, log files), integrate, e2e, review, PR | S1-S14 | inline | see L3 ✓ |

## Log

- **L1** (user, 2026-12-15): "Vamos con esa tanda y luego F3" — approving the batch of non-severe Judgment Day rows listed in the previous answer, then F3.
- **L2** (agent decisions):
  - S1: userinfo password runs to the last `@` before the host; userinfo without `:` is redacted when it is a token-like run of ≥ 16 chars.
  - S2: quoted values end at the matching unescaped quote; unquoted sensitive values run to the next whitespace (no longer stop at `,` `;`); keys add `pass`, `passphrase`, `credential`; `--password <v>` / `--token <v>` / `--secret <v>` CLI flags redact the next argument.
  - S3: JWT `eyJ…\.eyJ…\.…`, `sk_live_`/`sk_test_`/`rk_live_`, `npm_` (36 chars), `glpat-` (20+), all linear.
  - S4: absolute paths may contain single spaces between word characters when the path has ≥ 2 segments; single-component absolute paths outside cwd are hidden only when they are a known system root (`/etc`, `/opt`, `/root`, `/home`, `/Users`, `/var`, `/srv`, `/mnt`, `/tmp`); `$HOME/…` and `%USERPROFILE%\…` are hidden; Windows drive paths `X:\…` are hidden; `file://` URLs are treated as paths (hidden outside cwd) while other URLs stay intact.
  - S5: replace the regex cut with a `lastIndexOf`-style scan for the last whitespace.
  - S6: upper bounds — `timeoutMs` ≤ 60000, `retry.baseMs` ≤ `retry.maxMs` ≤ 3600000, `retry.maxAttempts` ≤ 100, `debounceSeconds` ≤ 3600, `excerpt.maxChars` ≤ 2000, `outbox.maxItems` ≤ 10000, `rateLimit.*` ≤ 1000; out of range → default + issue.
  - S7: non-boolean values for `enabled`, `excerpt.enabled`, `excerpt.redact` and `events.*` fail closed (`false`; `excerpt.redact` fails to `true`) with an issue.
  - S8: a relative `secretFile` resolves against agentDir.
  - S9: `stop()` wins over a running `flush()`; a stopped sender never reschedules.
  - S10: keep per-process limits (a cross-process limiter needs shared state); rename the docs to "per process (per session under Gentle Shell)" and log the limit honestly.
  - S11: on `session_start`, delete empty outbox files and state files untouched for 30 days whose outbox is empty; never delete a non-empty outbox; best effort, never blocks (bounded directory scan).
  - S12: dedupe on the signed body `id`; a malformed body gets 400.
- **L3** (evidence): T1 RED 10/58 then GREEN (S5 cut went from 6649 ms to under budget); T2 RED per S6-S12 then GREEN, S14 verified by a fresh TMPDIR run leaving no test dirs; T1 changed the `S21 never alters URLs` test to drop `file:///etc/hosts/x`, because L2 now hides file URLs. Combined: typecheck clean, 196/196, e2e OK; prose, in-cwd paths and non-file URLs unchanged in probes. README updated for S1-S4 limits, S6-S8 config, S10 per-process rate limit, S11 retention, S13 log files, S12 already documented.
- **L4** (review, ffbd146..295f3e1): native review lineage review-172e2f4a745fd577 approved (risk/resilience/reliability; the first risk-lens payload was refused at admission as malformed JSON and the reoffered slot succeeded). Advisories fixed test-first after closure: R1-002 an invalid `dryRun` now fails closed to `true` (no traffic); R1-001/R4-retention-toctou retention only deletes empty outboxes untouched for 1 hour, so a live session that may persist again is never swept. Open: R4-retention-scan-window (the scan cap always reads the same first entries; no log when the cap is hit); state-file check-then-delete gap remains but only for files idle 30 days.
