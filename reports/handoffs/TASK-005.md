---
task: TASK-005
agent: backend-engineer
model: claude-opus-5-5
attempt: 2
status: done_with_concerns
summary: "Fixed round 2 findings SEC-7 (tab-stripped <<- bodies, look-alike intercepted forms), the adapter-reachable part of SEC-8, and CR-5/SEC-9 (guard timeout now denies in framework projects). SEC-4, the guard-bash part of SEC-8, CR-6 and the guard-paths canonicalisation remain outside files_allowed; nothing was run in a live Codex session."
files_modified:
  - hooks/adapters/codex.mjs
  - tests/unit/codex-hook-adapter.test.mjs
tests:
  - cmd: node --test tests/unit/codex-hook-adapter.test.mjs
    exit_code: 0
    summary: "34 passed, 0 failed (4 new tests were red before the fix)"
  - cmd: npm run check
    exit_code: 0
    summary: "245 passed, 0 failed"
unresolved:
  - "SEC-4 open: config/protected-paths.json has no entry for hooks/adapters/**, .codex/hooks.json, .codex/config.toml, .codex/agents/**. Needs a human-approved protected task."
  - "SEC-8 guard-bash part open: hooks/lib/bash-rules.mjs stripHeredocs/heredocs treat an opener after # or inside an open quote as a heredoc, so 'cat #x <<EOF' followed by 'rm -rf /' is allowed on the Claude path. Needs a protected High task. The adapter now denies the apply_patch variants of this."
  - "CR-6 open: prefix wrappers (timeout, xargs, find -exec, /usr/bin/env) around shell apply_patch; fix belongs in LEADING in hooks/lib/bash-rules.mjs."
  - "SEC-2 residual in hooks/guard-paths.mjs (lexical matching for Claude Write/Edit) still open."
  - "Not run in a live Codex session; tree-sitter acceptance of the rejected forms is inferred from the reviewer's reading of invocation.rs."
risks:
  - "More false denies by design: any non-intercepted command whose heredoc body has a line starting with apply_patch (for example cat <<EOF writing docs), a quoted cd dir containing a backslash, and leading/trailing lines holding NBSP, FF, VT or CR."
  - "A guard timeout now denies where the framework is enabled; on slow machines a legitimate very long command may be refused with a 'split it' message."
  - "Guard crashes (not timeouts) still fail open, as in the Claude hooks."
decisions:
  - "SEC-7 fix 1: patch paths are the union of the raw body and the body with leading TABs stripped, for both Bash and apply_patch, rather than denying any TAB-led line. Extra paths only add checks."
  - "SEC-7 fix 2/3: the intercepted opener requires a non-empty quoted cd dir without backslash and a bare dir not starting with #; only lines of spaces and tabs count as blank before the opener and after the terminator."
  - "SEC-8 (adapter part): every heredoc body is scanned as commands for apply_patch, not only bodies fed to a shell."
  - "CR-5/SEC-9: runGuard tags spawn errors with their code; handle() denies on ETIMEDOUT when the framework is enabled and still fails open elsewhere. Spawn timeout stays 20 s; runGuard takes an optional { timeout } for tests."
next_steps:
  - "Re-run security and code review."
  - "Orchestrator: plan human-approved protected tasks for SEC-4, the bash-rules heredoc opener bug (SEC-8), LEADING wrappers (CR-6) and guard-paths canonicalisation."
  - "TASK-007: register the adapter without a short hook timeout (200 paths took about 10 s in round 2)."
  - "Smoke test in a real Codex session, including a <<- heredoc patch and a workdir outside the project."
blocker: null
---

## What changed
- `patchPathsAnyReading` checks paths from the raw patch text and from the text with leading TABs removed (bash `<<-` stripping).
- `INTERCEPTED_OPENER` rejects `cd ""`, `cd ''`, `cd #x`, and backslashes in quoted dirs; `BLANK` limits skipped lines to spaces/tabs.
- `runsApplyPatch` scans every heredoc body as commands (closes `cat #x <<'EOF'` + `apply_patch < p.txt`).
- `runGuard` attaches `code` to spawn errors; `handle` denies on ETIMEDOUT in framework projects (`enforcedRoot`). Unused `SHELL_PROGRAM` removed.

## Evidence
- Red first: 4 new tests failed against the round 2 adapter (`cd ""` form allowed, tab-stripped targets missing, timeout fail-open, runGuard error without code).
- Green: 34/34 adapter tests; 245/245 in npm run check.
- End-to-end with the real guards: the reviewer's SEC-7 body (Update src/a.js, then TAB + Add File .env, TAB TAB + Update File .claude/settings.json) via `<<-'EOF'` is denied for main and backend-engineer, with and without `cd src &&`.

## Notes for the next session
The ETIMEDOUT deny is unit-tested with a stub runner; a real 20 s guard timeout was not reproduced in this session.
