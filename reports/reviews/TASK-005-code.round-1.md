---
task: TASK-005
kind: code
reviewer: code-reviewer
model: claude-opus-5-5
round: 1
verdict: block
scope_checked:
  - hooks/adapters/codex.mjs
  - tests/unit/codex-hook-adapter.test.mjs
  - hooks/adapters/cursor.mjs, hooks/guard-bash.mjs, hooks/guard-paths.mjs, hooks/lib/common.mjs, hooks/lib/bash-rules.mjs, scripts/lib/project.mjs
  - openai/codex rust-v0.172.0 apply-patch parser/streaming_parser/invocation, core tools registry + exec_command + apply_patch handlers, hooks pre_tool_use/output_parser/command_runner/discovery, arg0
not_checked:
  - Live Codex session (Codex behaviour taken from source at rust-v0.172.0)
  - Remote environments, MCP and write_stdin paths
findings:
  - id: CR-1
    severity: high
    title: Bash workdir outside the project (or in a nested git repo) disables every guard
    location: hooks/adapters/codex.mjs:64
    confidence: 90
    status: open
    verified: false
    acceptance_ref: null
  - id: CR-2
    severity: low
    title: Shell apply_patch check misses cd forms other than a leading cd X && and can be desynchronised by a decoy header
    location: hooks/adapters/codex.mjs:39-57
    confidence: 85
    status: open
    verified: false
    acceptance_ref: null
  - id: CR-3
    severity: low
    title: Ask-to-deny reason joined without a sentence break
    location: hooks/adapters/codex.mjs:88
    confidence: 95
    status: open
    verified: false
    acceptance_ref: null
  - id: CR-4
    severity: info
    title: One sequential guard process per patched path
    location: hooks/adapters/codex.mjs:112-121
    confidence: 80
    status: open
    verified: false
    acceptance_ref: null
---

## Findings

### CR-1 — Bash workdir outside the project disables every guard (High, confidence 90)

Affects acceptance criterion 1: guard-bash decisions come back as deny.

- **Location:** `hooks/adapters/codex.mjs:64` takes the root hint from the payload cwd. `:95` spawns the guards with no project-dir anchor. The comment at `:55-56`, which says the payload cwd stays the session cwd, is wrong for Bash.
- **Impact:** Codex 0.172.0 sends the tool cwd, not the session cwd, as the Bash stdin `cwd`. `exec_command.rs:344-361` resolves `workdir` in `pre_tool_use_cwd`, and `hooks/src/events/pre_tool_use.rs:29-32,189` puts it into stdin; the hook process itself still runs in the session cwd. The guards take the root from `CLAUDE_PROJECT_DIR || input.cwd` (`hooks/lib/common.mjs:21-24`). Neither Codex nor this adapter sets `CLAUDE_PROJECT_DIR`; `cursor.mjs:94-97` does anchor it. When `workdir` is outside the project, or inside a nested repo or submodule, `frameworkRoot` returns null and both guards exit silently. That switches off the deny list, the ask list, the read-only rules and the shell patch check. Claude Code pins the root, so this gap exists only on the Codex path.
- **Reproduction (this review, CLAUDE_PROJECT_DIR unset, adapter run from the repo root, which has the framework enabled):** Bash `mkfs.ext4 /dev/sda1` with payload cwd `D:/projekti/milan-plugins` or `.../hooks` gives deny. With cwd `D:/projekti`, which is what Codex sends for `workdir: ".."`, there is no output and exit 0, so the call is allowed. A shell heredoc apply_patch adding `.env` is denied at the repo root. Adding `milan-plugins/.env` with cwd `D:/projekti` is allowed.
- **Fix:** In `runGuard`, spawn with `env: { ...process.env, CLAUDE_PROJECT_DIR: process.env.CLAUDE_PROJECT_DIR || process.cwd() }`. Keep the payload cwd so relative paths still resolve against the tool cwd. Fix the comment. Add a test with a payload cwd outside the project that expects deny. The e2e tests must then run the adapter with `cwd` set to the temp project.

### CR-2 — Shell apply_patch check gaps (Low, confidence 85)

- **Location:** `hooks/adapters/codex.mjs:39-57`
- **Impact:** Codex only intercepts the bare form and the `cd DIR &&` form (`invocation.rs:253-267`). Any other form runs the `apply_patch` binary that arg0 adds to PATH (`arg0/src/lib.rs:21-38`), from the shell cwd. Two cases give a false allow:
  1. With `cd .claude; apply_patch` (or pushd, or chained cd) and a header `*** Update File: settings.json`, the adapter checks `settings.json` against the session cwd.
  2. A header-like line before `*** Begin Patch`, for example in an earlier cat heredoc, leaves `inUpdate` true. The adapter then skips an indented `  *** Add File: .env`, which Codex accepts because it trims in StartedPatch mode.
- **Reproduction:** Calling `patchPaths` directly returned `["decoy"]` for case 2 and `["settings.json"]` for case 1.
- This is not a regression: guard-bash does not path-check shell writes on Claude either.
- **Fix:** Reset `inUpdate` on `*** Begin Patch`. Track cd/pushd across segments with `cdJoin` from bash-rules. When the working directory is unknown, check each path against every cd target as well as as given.

### CR-3 — Ask-to-deny message joined without a break (Low, confidence 95)

- **Location:** `hooks/adapters/codex.mjs:88`
- **Impact:** guard-paths reasons end without a period, so the model sees "...must approve this edit Codex hooks cannot ask..." (observed). A missing reason would print "undefined".
- **Fix:** Normalise the end of the reason to one period before appending, or join with a dash.

### CR-4 — Sequential per-path guard processes (Info, confidence 80)

- **Location:** `hooks/adapters/codex.mjs:112-121`
- **Impact:** Codex times out PreToolUse hooks after 10 minutes by default (`discovery.rs:957`). Only a patch with thousands of files could hit that and fail open. The handoff already lists this risk.
- **Suggestion:** Run the checks with bounded parallelism or cap the path count.

## Questions

- A read-only agent running apply_patch in the shell with a body that is not inline (a file via substitution or stdin) is caught by neither guard. Is that covered by the sandbox for review agents in TASK-006?

## Verified claims

- Header parsing matches `streaming_parser.rs` at rust-v0.172.0:
  - Outside Update mode, headers are matched on the fully trimmed line.
  - In Update mode, they are matched on the line with only the end trimmed, and Move to is accepted without trimming the start.
  - A `+` content line is never a header.
  - Over-matching only adds denies.
- The deny output shape matches `output_parser.rs`.
- `agent_type` is sent only for subagents.
- Malformed input fails open silently.
- The CLI entry works with any drive-letter casing.
- Changes stay within files_allowed.

## Validation re-run

- `node --test tests/unit/codex-hook-adapter.test.mjs`: exit 0, 17 passed, 0 failed (matches the handoff).
- `npm run check`: exit 0, 228 passed, 0 failed (matches the handoff).
- Ad-hoc adapter runs and `patchPaths` probes as described above.

## Coverage statement

I read both new files in full, the guards and libs they call, and the Cursor adapter. I checked the assumptions against the openai/codex source at rust-v0.172.0 and ran the validation, the full suite and targeted reproductions. Not checked: a live Codex session, so the hook process cwd that the CR-1 fix relies on comes from the source and was not observed; remote environments, MCP and write_stdin. This was not a dedicated security review. Finding nothing would not have proved correctness.
