---
task: TASK-005
kind: security
reviewer: security-reviewer
model: claude-opus-5-5
round: 1
verdict: block
scope_checked: [hooks/adapters/codex.mjs, tests/unit/codex-hook-adapter.test.mjs, reports/handoffs/TASK-005.md, hooks/guard-bash.mjs, hooks/guard-paths.mjs, hooks/lib/common.mjs, scripts/lib/glob.mjs, scripts/lib/project.mjs, config/protected-paths.json, "openai/codex rust-v0.172.0 apply-patch, path-uri, hooks, exec_command, apply_patch handler, arg0", "node --test (17/17 pass)", "adapter probes without CLAUDE_PROJECT_DIR"]
not_checked: [live Codex session, "Rust trailing-dot write (inferred)", "guard-bash PowerShell/cmd coverage", "MCP/extension/code-mode tools", remote environments, symlinks]
findings:
  - {id: SEC-1, severity: high, title: "exec_command workdir becomes hook cwd; workdir outside project disables all guards", location: "hooks/adapters/codex.mjs:64", confidence: 90, status: open, verified: true, acceptance_ref: null}
  - {id: SEC-2, severity: high, title: "Windows aliases (8.3, ::$DATA, trailing dot) in patch paths skip protected-path rules", location: "hooks/guard-paths.mjs:20", confidence: 85, status: open, verified: true, acceptance_ref: null}
  - {id: SEC-3, severity: medium, title: "Shell apply_patch without heredoc is not path-checked nor seen as a write", location: "hooks/adapters/codex.mjs:52", confidence: 70, status: open, verified: true, acceptance_ref: null}
  - {id: SEC-4, severity: medium, title: "Codex adapter and .codex config are not protected paths", location: "config/protected-paths.json:50", confidence: 90, status: open, verified: true, acceptance_ref: null}
  - {id: SEC-5, severity: low, title: "Sequential per-path guard spawns can exceed hook timeout (Codex then runs the tool)", location: "hooks/adapters/codex.mjs:113", confidence: 60, status: open, verified: false, acceptance_ref: null}
  - {id: SEC-6, severity: info, title: "Deny with empty reason is not a block in Codex", location: "hooks/adapters/codex.mjs:86", confidence: 80, status: open, verified: false, acceptance_ref: null}
---

## Findings

Attacker: the Codex agent (misbehaving or prompt-injected). It controls tool_input.command and exec_command workdir and shell.

### SEC-1 (High, CWE-807, OWASP A01, conf 90)
- Location: codex.mjs:64. The payload cwd is the only root signal (common.mjs:20 frameworkRoot), and Codex sets no CLAUDE_PROJECT_DIR.
- Codex source: exec_command pre_tool_use_cwd = resolved model workdir; hooks/events/common.rs command_input_cwd puts it in stdin cwd. The hook process itself runs in the session cwd. The handoff claim "payload cwd = session cwd" is wrong for shell calls.
- Exploit: exec_command with workdir ".." and cmd "cd milan-plugins && git reset --hard" passes, because findProjectRoot finds no framework and the guards exit 0.
- Reproduced:
  - git reset --hard: repo gives deny, parent gives ALLOW.
  - catastrophic delete: repo gives deny, C:/ gives ALLOW.
  - code-reviewer redirect write: repo gives deny, parent gives ALLOW.
- Fix: in runGuard, spawn with env CLAUDE_PROJECT_DIR = existing value or findProjectRoot(process.cwd()), as cursor.mjs does. Keep the payload cwd for path resolution only.
- Test: run the adapter with cwd set to the temp project, and send payload cwd = parent or / with the cases above. Expect deny.

### SEC-2 (High, CWE-41, OWASP A01, conf 85)
- Location: guard-paths.mjs:20-21 does lexical matching only. Reached via codex.mjs:67/72, which passes paths verbatim.
- Codex PathUri.join does not resolve filesystem aliases. NTFS honours 8.3 names and ::$DATA, and Win32 non-verbatim paths drop trailing dots.
- Verified here (D: has 8.3 names CLAUDE~2, GITHUB~1, PROJEC~1). The adapter returns ALLOW for each of these, while .claude/settings.json gives deny:
  - .claude/settings.json.
  - .claude/settings.json::$DATA
  - .env::$DATA
  - hooks/guard-bash.mjs.
  - hooks/hooks.json.
  - CLAUDE~2/settings.local.json
  - GITHUB~1/workflows/x.yml
  - PROJEC~1/risk-acceptances.md
- The 8.3 and ADS forms are pre-existing for Claude Write too. The trailing dot is specific to Codex.
- Fix in scope: on win32, deny patch paths with a segment ending in . or a space, a colon other than a drive prefix, or ~digit.
- Separate protected task: canonicalise in guard-paths with realpathSync.native on the deepest existing ancestor.
- Test: the alias list above gives deny.

### SEC-3 (Medium, CWE-184, conf 70)
- Location: codex.mjs:52. Only literal heredoc text is parsed. Codex intercepts only heredoc forms; other forms run the arg0 apply_patch on PATH and write files.
- Reproduced: these all give ALLOW, including for code-reviewer, while echo > src/a.js from code-reviewer gives deny:
  - apply_patch "$(cat p.txt)"
  - cat p.txt | apply_patch
  - a printf-built patch naming .claude/settings.json
- Fix: if apply_patch/applypatch is a command word and no heredoc patch parses, deny with a "use the apply_patch tool" message.
- Test: the three forms give deny.

### SEC-4 (Medium, CWE-732, OWASP A05, conf 90)
- **/hooks/*.mjs does not match hooks/adapters/codex.mjs or cursor.mjs, and .codex/hooks.json and .codex/config.toml are unprotected (verified with matchesAny).
- Exploit: an agent no-ops the adapter or unregisters the hook without approval.
- Fix (human-approved, out of scope): add **/hooks/adapters/**, **/.codex/hooks.json, **/.codex/config.toml and **/.codex/agents/** to ask.

### SEC-5 (Low, CWE-636/CWE-400, conf 60)
- Measured 52 ms per path (51 paths took 2652 ms). The Codex PreToolUse default timeout is 600 s, and a timeout lets the tool run.
- Fix: cap paths (for example, more than 200 gives deny "split the patch"). TASK-007 must not set a short timeout.

### SEC-6 (Info, CWE-754, conf 80)
- Codex output_parser blocks a deny only when the reason, trimmed, is non-empty. codex.mjs:86-88 forwards the guard reason unchecked; a missing one becomes "undefined" text for ask.
- Fix: reason?.trim() or a default reason.

## Verified claims
- ask is turned into deny.
- Header parsing matches streaming_parser.rs: Update-mode leading whitespace, Unicode trim, CRLF, content lines.
- Malformed input fails open without a stack trace.
- Move to destinations are checked.

## Coverage statement
Reviewed the adapter CLI, toClaude, patchPaths, shellPatchPaths, fromClaude, runGuard and handle, and the data flow into the unchanged guards. I applied the OWASP baseline and the input-validation references, ran local spawnSync probes with no writes, and fetched the public Codex source at the tag.

Not reviewed: a live Codex run, guard-bash PowerShell coverage, MCP/extension tools, remote environments, symlinks.

This review does not show the adapter is secure.
