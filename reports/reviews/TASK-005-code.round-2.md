---
task: TASK-005
kind: code
reviewer: code-reviewer
model: claude-opus-5-5
round: 2
verdict: approve_with_notes
scope_checked:
  - hooks/adapters/codex.mjs
  - tests/unit/codex-hook-adapter.test.mjs
  - hooks/guard-bash.mjs, hooks/guard-paths.mjs, hooks/lib/common.mjs, hooks/lib/bash-rules.mjs, scripts/lib/project.mjs, hooks/adapters/cursor.mjs
not_checked:
  - Live Codex session (hook process cwd taken from round 1 source reading)
  - openai/codex source not re-read this round; remote envs, MCP, write_stdin
findings:
  - id: CR-1
    severity: high
    title: Bash workdir outside the project disables every guard
    location: hooks/adapters/codex.mjs:143-147
    confidence: 95
    status: fixed
    verified: true
    acceptance_ref: null
  - id: CR-2
    severity: low
    title: Shell apply_patch cd forms and decoy header
    location: hooks/adapters/codex.mjs:51,60-102
    confidence: 90
    status: fixed
    verified: true
    acceptance_ref: null
  - id: CR-3
    severity: low
    title: Ask-to-deny reason joined without a sentence break
    location: hooks/adapters/codex.mjs:190-197
    confidence: 95
    status: fixed
    verified: true
    acceptance_ref: null
  - id: CR-4
    severity: info
    title: One sequential guard process per patched path
    location: hooks/adapters/codex.mjs:25,172-174
    confidence: 90
    status: fixed
    verified: true
    acceptance_ref: null
  - id: CR-5
    severity: medium
    title: 20 s guard timeout fails open on a long Bash command that Claude Code would still judge
    location: hooks/adapters/codex.mjs:201,230-233
    confidence: 95
    status: open
    verified: false
    acceptance_ref: null
  - id: CR-6
    severity: info
    title: Prefix wrappers (timeout, xargs, find -exec, /usr/bin/env) still run shell apply_patch unnoticed
    location: hooks/adapters/codex.mjs:86-102
    confidence: 95
    status: open
    verified: false
    acceptance_ref: null
---

## Findings

### Round 1 re-check

- CR-1 fixed and verified. guardEnv pins CLAUDE_PROJECT_DIR to the session project; runGuard and adapterDenial use it. Reproduced from the repo root with CLAUDE_PROJECT_DIR unset: mkfs with payload cwd D:/projekti is denied, and apply_patch adding milan-plugins/.env with that cwd is denied. A session in a non-framework dir with payload cwd in the project still denies git reset --hard (fallback works). Tests 172-198 cover parent dir, fs root, nested repo, fallback.
- CR-2 fixed and verified. Begin Patch resets inUpdate (test 251). Only the intercepted heredoc form is allowed; I probed 33 shell forms (env, command, exec, nohup, sudo, time, !, subshell, brace group, loop, pipe, &, ./apply_patch, upper case, sh -c, bash -c with cd, cmd /c, powershell, trailing command, opener redirect) and all were denied. Remaining gaps are CR-6.
- CR-3 fixed and verified (test 308-318, blank reason never emitted).
- CR-4 fixed and verified: more than 200 paths is denied before any guard runs. 200 real paths took 10.5 s end to end here, so TASK-007 must not register a hook timeout below about 30 s.

### CR-5 - 20 s guard timeout fails open on a long Bash command (Medium, confidence 95)

- Location: hooks/adapters/codex.mjs:201 (timeout 20000) and :230-233 (ETIMEDOUT treated as fail-open).
- Impact: guard-bash is superlinear. Past 20 s the adapter allows the call, including deny-list and ask-list commands. The Codex hook timeout defaults to 600 s, so the adapter's own limit is what cuts the check short. Claude Code gives the same guard 60 s, so roughly 140k-250k character commands are guarded on Claude and not on Codex. Injected content could steer the model into such a command. The 100k cap protects only the adapter's own scan. cursor.mjs has the same limit (pre-existing, out of scope).
- Reproduction: command = "git reset --hard; echo " plus (double-quote, backslash) x 100000, 200023 chars, session and payload cwd at the repo root. Result after 20067 ms: no stdout, exit 0, stderr "guard-bash.mjs failed, failing open (guard could not run: ETIMEDOUT)". guard-bash alone on the 100k version returns ask after 9.7 s.
- Fix: when the framework is enabled, turn a guard timeout into deny ("command too long to check; split it") and keep fail-open for crashes. Alternatively raise the spawn timeout close to the registered hook timeout and note that for TASK-007. Add a test with a runner that throws an ETIMEDOUT error.

### CR-6 - Prefix wrappers still run shell apply_patch unnoticed (Info, confidence 95)

- Location: hooks/adapters/codex.mjs:86-102, via LEADING in hooks/lib/bash-rules.mjs:181.
- Impact: adapterDenial allows timeout 5 apply_patch, /usr/bin/env apply_patch, a which-substitution as the program, xargs ... apply_patch, find -exec apply_patch and a python subprocess. End to end, a printf of a patch piped into timeout 5 apply_patch from a code-reviewer is allowed, so a read-only agent can write. guard-bash already has this gap on Claude (timeout 5 tee src/a.js from a code-reviewer is allowed), and it does not path-check shell writes for write agents. The handoff discloses this; it is not a regression.
- Fix (follow-up, outside files_allowed): teach LEADING in bash-rules about timeout, stdbuf, ionice, path-qualified env and find -exec. That fixes both guards.

## Questions

- Does the TASK-006 read-only sandbox for review agents independently close CR-6 for read-only agents?

## Validation re-run

- node --test tests/unit/codex-hook-adapter.test.mjs: exit 0, 30 passed, 0 failed, 0 skipped (matches the handoff).
- npm run check: exit 0, 241 passed, 0 failed (matches the handoff).
- Ad-hoc: the CR-1 reproductions through the CLI, 33 shell forms through handle, 6 wrapper forms through the real guards as code-reviewer, 200-path timing, hostile-scan timing near the 100k cap (up to 9 s, then deny), and the CR-5 reproduction.

## Coverage statement

I read both files in full, along with the guards, common.mjs, the bash-rules segmenter and normaliser, project.mjs and cursor.mjs. Malformed input (12 shapes) fails open with no output and no stack trace. The Windows alias e2e test ran on this machine. Changes stay within files_allowed. Not checked: a live Codex session, the openai/codex source this round, remote environments, MCP and write_stdin. This was not a security review: SEC-2 and SEC-4 belong to the security reviewer. Having no blocking findings does not prove the code correct.
