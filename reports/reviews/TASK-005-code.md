---
task: TASK-005
kind: code
reviewer: code-reviewer
model: claude-opus-5-5
round: 3
verdict: approve_with_notes
scope_checked: [hooks/adapters/codex.mjs, tests/unit/codex-hook-adapter.test.mjs, reports/handoffs/TASK-005.md, "hooks/lib/bash-rules.mjs segments/heredocs/normalizeSegment", "hooks/guard-bash.mjs black-box probes"]
not_checked: [live Codex session, tree-sitter acceptance of the rejected forms, openai/codex source this round, "remote envs, MCP, write_stdin"]
findings:
  - {id: CR-1, severity: high, title: "Bash workdir outside the project disables every guard", location: "hooks/adapters/codex.mjs:161", confidence: 95, status: fixed, verified: true, acceptance_ref: null}
  - {id: CR-2, severity: low, title: "Shell apply_patch cd forms and decoy header", location: "hooks/adapters/codex.mjs:76", confidence: 90, status: fixed, verified: true, acceptance_ref: null}
  - {id: CR-3, severity: low, title: "Ask-to-deny reason joined without a sentence break", location: "hooks/adapters/codex.mjs:214", confidence: 95, status: fixed, verified: true, acceptance_ref: null}
  - {id: CR-4, severity: info, title: "One sequential guard process per patched path", location: "hooks/adapters/codex.mjs:196", confidence: 90, status: fixed, verified: true, acceptance_ref: null}
  - {id: CR-5, severity: medium, title: "20 s guard timeout fails open on a long Bash command", location: "hooks/adapters/codex.mjs:262", confidence: 95, status: fixed, verified: true, acceptance_ref: null}
  - {id: CR-6, severity: info, title: "Prefix wrappers (timeout, xargs, find -exec, /usr/bin/env) run shell apply_patch unnoticed", location: "hooks/lib/bash-rules.mjs:179", confidence: 95, status: open, verified: false, acceptance_ref: null}
  - {id: CR-7, severity: medium, title: "Quoted string ending in a backslash hides following lines from the shell apply_patch check", location: "hooks/adapters/codex.mjs:108", confidence: 95, status: open, verified: true, acceptance_ref: null}
  - {id: CR-8, severity: low, title: "Scanning every heredoc body denies docs and commit messages showing apply_patch in backticks", location: "hooks/adapters/codex.mjs:107", confidence: 95, status: open, verified: true, acceptance_ref: null}
---

## Findings

### Round 2 re-check
- CR-5 fixed and verified. I re-ran the round 2 CLI reproduction: a 200,023-char git reset --hard command, repo root, CLAUDE_PROJECT_DIR unset. It now returns deny ("guard-bash.mjs timed out") after 20 s with exit 0; before the fix it failed open. Tests 345-363 cover framework deny, non-framework fail-open and the ETIMEDOUT tag. A crash with no code still fails open (test 149).
- CR-6 is still open. It is outside files_allowed, and the handoff discloses it.
- CR-1 to CR-4 still pass.
- The SEC-7 changes cause no regression on legitimate intercepted forms. Still allowed: cd to an absolute path, cd to a quoted path with a space, applypatch, and the dash form with a TAB terminator. The tab-stripped union denies the SEC-7 body end to end.

### CR-7 - Quoted string ending in a backslash hides the following lines (Medium, confidence 95)
- **Location:** codex.mjs:108 relies on segments() in bash-rules.mjs:166, which keeps a quote open whenever the previous character is a backslash.
- **Why that is wrong:** In bash a backslash inside single quotes is literal, so the quote does close. Inside double quotes, two backslashes before the quote also let it close. segments() therefore merges the next physical lines into one echo segment.
- **Impact:** runsApplyPatch never sees apply_patch, so the adapter deny is skipped. A read-only Codex agent can run the arg0 apply_patch on a patch file it prepared and write with no path check.
- **Same flaw on the Claude path (outside this diff):** guard-bash allows "cp x src/a.js" for a code-reviewer when it sits behind such a line.
- **Reproduction (handle() with the real guards):** I sent three lines: echo with a single-quoted "a" plus a backslash; then "apply_patch < p.txt"; then "echo x".
  - code-reviewer: ALLOW.
  - The double-quoted variant (two backslashes), main and code-reviewer: ALLOW.
  - Piping the same text into bash with "echo RAN-AS-COMMAND" in the middle prints RAN-AS-COMMAND, so the line does run.
- **Handoff:** it claims the adapter-reachable part of SEC-8 is closed, but this form is not.
- **Fix (inside files_allowed):** When /apply_?patch/ matches, also split each physical line of stripHeredocs(command) on semicolon, ampersand, pipe, dollar-paren and backtick, ignoring quotes. Deny if any piece's program is apply_patch. Add both reproductions as deny tests.
- **Root fix:** segments() should honour no escapes inside single quotes and count preceding backslashes inside double quotes. That needs a protected task and also fixes guard-bash; escalate it with SEC-8.

### CR-8 - Every heredoc body is scanned, so harmless text is denied (Low, confidence 95)
- **Location:** codex.mjs:107 scans every heredoc body as commands, and lines 110-111 split that body text on backticks and dollar-paren.
- **Impact:** Introduced this round. A non-intercepted command whose quoted heredoc body shows apply_patch in backticks is denied with "use the apply_patch tool". That message makes no sense for a commit. The handoff risk ("a line starting with apply_patch") understates the scope. The TASK-009 docs and the commit messages for these tasks will hit this.
- **Reproduction (each body is one heredoc line with apply_patch in backticks):**
  - git commit -F - with that body: DENY.
  - cat > docs/a.md with that body: DENY.
- **Fix:** Scan a body as commands only in these cases:
  - the opener prefix has an unquoted hash or an unbalanced quote;
  - the consumer is a shell;
  - the delimiter is unquoted.

  Add the two reproductions as allow tests, or document the wider risk.

## Questions
- Does the TASK-006 read-only sandbox close CR-6 and CR-7 for review agents?

## Validation re-run
- node --test tests/unit/codex-hook-adapter.test.mjs: exit 0, 34 pass, 0 fail (matches the handoff).
- npm run check: exit 0, 245 pass, 0 fail (matches the handoff).
- Ad-hoc probes: the CR-5 end-to-end reproduction, CR-7 through handle(), guard-bash and bash, CR-8 false denies, and legitimate intercepted forms.
- Changes stay inside files_allowed.

## Coverage statement
- Inspected: both files in full, the handoff, the round 2 code and security reviews, and the bash-rules heredoc and segmenter code.
- Not checked: a live Codex session; tree-sitter acceptance of the newly denied forms (I relied on the security reviewer); the Codex source this round; remote envs, MCP and write_stdin; a guard-paths timeout.
- This was not a security review. SEC-4, the SEC-2 residual and the guard-bash parts of SEC-8, CR-6 and CR-7 need protected follow-up tasks.
- No blocking findings does not prove the code correct.
