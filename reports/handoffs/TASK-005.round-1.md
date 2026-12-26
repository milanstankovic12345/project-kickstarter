---
task: TASK-005
agent: backend-engineer
model: claude-sonnet-5-5
attempt: 0
status: done_with_concerns
summary: Added hooks/adapters/codex.mjs, which runs the unchanged guard-bash and guard-paths on Codex PreToolUse payloads and turns ask into deny, with 17 passing tests. Not verified against a live Codex session.
files_modified:
  - hooks/adapters/codex.mjs
  - tests/unit/codex-hook-adapter.test.mjs
tests:
  - cmd: node --test tests/unit/codex-hook-adapter.test.mjs
    exit_code: 0
    summary: 17 passed, 0 failed (before implementation the file failed with ERR_MODULE_NOT_FOUND)
  - cmd: npm run check
    exit_code: 0
    summary: 228 passed, 0 failed (working tree also held untracked codex-routing files not part of this task)
unresolved:
  - Not run inside a live Codex session; the contract comes from the hooks docs and the openai/codex source and schema at tag rust-v0.172.0 (matches the locally installed codex-cli 0.172.0).
  - config/protected-paths.json (outside this task's scope) has no entry for .codex/hooks.json, .codex/config.toml, .codex/agents/** or hooks/adapters/**, so an agent can edit the Codex guard wiring or this adapter without approval.
risks:
  - Fails open by design on guard failure; Codex also lets the tool run if a hook times out. The adapter spawns one guard process per patched path, so a patch with thousands of files could exceed the hook timeout.
  - Relative paths resolve against the payload cwd (documented as the session cwd). A shell call with its own workdir, or a patch with an Environment ID header, may be judged against the wrong directory.
  - Detection of a patch run through the shell is heuristic; only the `cd <dir> && apply_patch` working-directory form is followed. It can over-match a command that merely quotes a patch (false deny, never a false allow).
  - Per the docs, Codex tool hooks are a guardrail and not a complete boundary (write_stdin, hosted tools and some tool paths skip them). MCP file writes are not checked by this adapter.
  - Codex built-in agent types other than framework names are treated by the guards as write-access subagents.
decisions:
  - agent_type is passed through so read-only and subagent rules apply (field is in the v0.172.0 pre-tool-use input schema).
  - Allow is exit 0 with empty stdout; only deny is ever emitted.
  - Bash commands that run apply_patch with a patch body also get the path check, because guard-bash ignores heredoc bodies.
  - Move to destinations are checked as well as Add, Delete and Update File.
next_steps:
  - "TASK-007: register `node <runtime>/hooks/adapters/codex.mjs` (no arguments) for PreToolUse Bash and apply_patch, and do not set a short timeout. The adapter does not handle SessionStart."
  - "TASK-008: the exported runtime needs hooks/adapters/codex.mjs together with hooks/lib, both guards, scripts/lib and config."
  - "Orchestrator: plan a human-approved task adding the Codex paths to config/protected-paths.json."
  - Smoke test in a real Codex session after trusting the hooks via /hooks.
blocker: null
---

## What changed
- `hooks/adapters/codex.mjs`: `patchPaths`, `toClaude` (returns a list of guard checks), `fromClaude`, `runGuard`, `handle`, CLI entry reading stdin.
- `tests/unit/codex-hook-adapter.test.mjs`: unit tests plus end-to-end runs through the real guards.

## Evidence
- Docs: https://developers.openai.com/codex/hooks redirected to https://learn.chatgpt.com/docs/hooks. apply_patch reports tool_name apply_patch with the patch in tool_input.command; ask is unsupported and the call continues.
- Format sources: codex-rs/apply-patch/src/{parser,streaming_parser,invocation}.rs and codex-rs/core/src/tools/handlers/apply_patch.rs at rust-v0.172.0.

Sample used:

    *** Begin Patch
    *** Add File: path/add.py
    +abc
    *** Delete File: path/delete.py
    *** Update File: path/update.py
    *** Move to: path/update2.py
    @@ def f():
    -    pass
    +    return 123
    *** End Patch

## Notes for the next session
Header parsing mirrors Codex leniency: Unicode whitespace is trimmed, except leading whitespace inside an Update hunk, where it marks a context line.
