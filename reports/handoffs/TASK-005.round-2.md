---
task: TASK-005
agent: backend-engineer
model: claude-sonnet-5-5
attempt: 1
status: done_with_concerns
summary: "Fixed the round 1 review findings that fit this task's scope (CR-1/SEC-1, CR-2, CR-3, CR-4, SEC-3, SEC-5, SEC-6 and the in-scope part of SEC-2). SEC-4 needs a protected config change outside scope, and nothing was run in a live Codex session."
files_modified:
  - hooks/adapters/codex.mjs
  - tests/unit/codex-hook-adapter.test.mjs
tests:
  - cmd: node --test tests/unit/codex-hook-adapter.test.mjs
    exit_code: 0
    summary: "30 passed, 0 failed"
  - cmd: npm run check
    exit_code: 0
    summary: "241 passed, 0 failed (working tree also holds untracked codex-routing files from another task)"
unresolved:
  - "SEC-4 open. config/protected-paths.json has no entry for hooks/adapters/**, .codex/hooks.json, .codex/config.toml or .codex/agents/**. It is outside files_allowed and needs a human-approved task."
  - "SEC-2 partly open. guard-paths still matches paths lexically, so 8.3 and ::$DATA spellings still pass for Claude Write/Edit. The fix belongs in hooks/guard-paths.mjs (realpathSync.native on the deepest existing ancestor). Symlinks are not covered either."
  - "Not run inside a live Codex session. The CR-1/SEC-1 fix relies on the hook process running in the session cwd, which the reviewers took from openai/codex source at rust-v0.172.0."
risks:
  - "Detection of apply_patch as a shell command word is best effort. Forms such as timeout 5 apply_patch, find -exec, a variable holding the program name or an interpreter subprocess are not denied unless the patch text is inline and path-checked."
  - "An inherited CLAUDE_PROJECT_DIR is honoured, as both reviews asked. If it points at a directory without the framework, the guards are off."
  - "False denies by design: any shell apply_patch other than [cd DIR &&] apply_patch with a quoted heredoc (including chaining a command after it); on Windows any ~N, trailing-dot or colon segment; patches over 200 files; non-intercepted shell commands over 100000 characters that mention apply_patch."
  - "Fails open on guard failure or internal error, and Codex lets the tool run if the hook times out. The existing guard-bash subprocess has its own 20 s limit on hostile input."
decisions:
  - "CLAUDE_PROJECT_DIR is set to the session project only when that project has the framework; otherwise the payload cwd still selects the root, so a framework project reached through workdir stays guarded."
  - "CR-2 and SEC-3 are closed by allowing only the shell form Codex intercepts and denying the rest, instead of tracking cd chains across segments. Inline patch text is still path-checked in any form."
  - "The adapter's own denials apply only where the framework is enabled."
  - "SHORT_NAME matches the 8.3 shape rather than any ~digit, to reduce false denies."
  - "Process note. Before a hook refused an Edit outside the project, I had written two temporary files into the session scratchpad through the shell (codex.orig.mjs, probe.mjs). I made no further writes there and ran the probes from stdin; the two files are left in place."
next_steps:
  - "Re-run code and security review."
  - "Orchestrator: plan human-approved tasks for SEC-4 (protected paths) and the guard-paths canonicalisation."
  - "Orchestrator: guard-bash did not block subagent shell writes outside the project, while the Edit guard did."
  - "TASK-007: register node <runtime>/hooks/adapters/codex.mjs with no arguments for PreToolUse Bash and apply_patch, without a short timeout."
  - "Smoke test in a real Codex session, including a shell call with a workdir outside the project."
blocker: null
---

## What changed
- CR-1/SEC-1: `guardEnv` pins the guards to the session project; the payload cwd only resolves relative paths.
- CR-2/SEC-3: shell `apply_patch` is denied unless it is the intercepted heredoc form; `*** Begin Patch` resets the update-hunk state.
- SEC-2: on win32, alias segments in the header, the `cd` target or the root-relative path are denied (`windowsAlias`).
- SEC-5/CR-4: more than 200 files is denied; oversized command scans are denied.
- SEC-6/CR-3: reason is never blank, and the ask note starts a new sentence.

## Evidence
- Red: with only stub exports added to the old adapter, 10 of the new tests failed; the oversized-command test failed before its cap.
- Reproductions from the repo root: mkfs, git reset --hard and a reviewer redirect with workdir set to the parent folder all deny; the five alias spellings tried deny; `grep -rn apply_patch hooks` is allowed.
- Timing before the size cap: up to 15 s for a hostile command of 100000 characters.

## Notes for the next session
The code review question about a read-only agent piping a patch body into shell apply_patch is covered by the form check for the common forms listed in the tests.
