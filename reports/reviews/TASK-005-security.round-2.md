---
task: TASK-005
kind: security
reviewer: security-reviewer
model: claude-opus-5-5
round: 2
verdict: block
scope_checked: [hooks/adapters/codex.mjs, tests/unit/codex-hook-adapter.test.mjs, reports/handoffs/TASK-005.md, hooks/guard-bash.mjs, hooks/guard-paths.mjs, hooks/lib/bash-rules.mjs, hooks/lib/common.mjs, scripts/lib/project.mjs, "openai/codex rust-v0.172.0 invocation.rs, parser.rs, standalone_executable.rs, arg0, shell.rs, shell_detect.rs, unified_exec.rs, hooks command_runner.rs and pre_tool_use.rs", "node --test (30/30 pass)", "local probes, no writes"]
not_checked: [live Codex session, "tree-sitter parse of the SEC-7 forms (inferred from the query)", "remote environments (*** Environment ID)", MCP/write_stdin, symlinks/junctions, "guard-bash ReDoS beyond two patterns"]
findings:
  - {id: SEC-1, severity: high, title: "exec_command workdir outside project disabled all guards", location: "hooks/adapters/codex.mjs:143", confidence: 90, status: fixed, verified: true, acceptance_ref: null}
  - {id: SEC-2, severity: high, title: "Windows alias spellings in patch paths skip protected-path rules", location: "hooks/adapters/codex.mjs:151", confidence: 85, status: fixed, verified: true, acceptance_ref: null}
  - {id: SEC-3, severity: medium, title: "Shell apply_patch without heredoc not path-checked", location: "hooks/adapters/codex.mjs:86", confidence: 70, status: fixed, verified: true, acceptance_ref: null}
  - {id: SEC-4, severity: medium, title: "Codex adapter and .codex config are not protected paths", location: "config/protected-paths.json:50", confidence: 90, status: open, verified: true, acceptance_ref: null}
  - {id: SEC-5, severity: low, title: "Per-path guard spawns could exceed hook timeout", location: "hooks/adapters/codex.mjs:172", confidence: 60, status: fixed, verified: true, acceptance_ref: null}
  - {id: SEC-6, severity: info, title: "Deny with empty reason is not a block in Codex", location: "hooks/adapters/codex.mjs:194", confidence: 80, status: fixed, verified: true, acceptance_ref: null}
  - {id: SEC-7, severity: high, title: "Non-intercepted shell form accepted as intercepted; dash heredoc tab stripping hides patch headers", location: "hooks/adapters/codex.mjs:63", confidence: 70, status: open, verified: false, acceptance_ref: null}
  - {id: SEC-8, severity: info, title: "Pre-existing: heredoc opener inside comment or open quote hides executed lines from guard-bash", location: "hooks/lib/bash-rules.mjs:117", confidence: 90, status: open, verified: true, acceptance_ref: null}
  - {id: SEC-9, severity: info, title: "Guard timeout fails open", location: "hooks/adapters/codex.mjs:208", confidence: 60, status: open, verified: false, acceptance_ref: null}
---

## Findings

Attacker: the Codex agent (misbehaving or prompt-injected).

### SEC-7 (High, CWE-436/CWE-184, OWASP A01, conf 70)
- Location: codex.mjs:63-76 decides "intercepted" by regex; :168 then skips runsApplyPatch and :122 parses the raw text.
- Codex decides with a tree-sitter query (invocation.rs:297-341). When the regex matches and the query does not, the shell runs the arg0 apply_patch binary, which reads stdin (standalone_executable.rs). With a dash heredoc (<<-) bash strips leading tabs. The adapter keeps them, so in an Update hunk a TAB-led header is context to the adapter but a real header to the binary.
- Forms the regex accepts and the query does not: cd "" && apply_patch (an empty string has no string_content node). Likely also a first line of only NBSP, formfeed or VT, which JS trim() skips and bash runs and continues past.
- Reproduced: handle() with the real guards on this repo gives ALLOW for main and backend-engineer. Body: Update src/a.js, then TAB + "*** Add File: .env", then TAB + "*** Update File: .claude/settings.json".
  - patchPaths(raw) = [src/a.js]; tab-stripped = [src/a.js, .env, .claude/settings.json].
  - Bash confirmed the tab stripping for both prefixes.
  - Not run in Codex.
- Impact: unapproved writes to ask-protected paths (.env, .claude/settings.json, hooks/**), skipping subagent_deny and scope rules. Same class as round-1 SEC-2.
- Fix:
  1. For <<-, check the union of paths from the raw body and the tab-stripped body, or deny when any body line starts with a TAB.
  2. Reject an empty quoted cd dir, a bare dir starting with #, and a backslash in a quoted dir.
  3. Only skip leading lines that are empty or hold just spaces and tabs.
- Test: each form gives deny.

### SEC-8 (Info here; pre-existing; escalate as High for guard-bash; CWE-184, conf 90)
- bash-rules.mjs:117-130 stripHeredocs/heredocs match a heredoc opener after a # comment or inside an open double quote. Bash opens no heredoc there, so the body lines run as commands that both checkers drop as data.
- Reproduced with guard-bash on the Claude path: cat #x <<'EOF' / rm -rf / / EOF gives allow.
- Via the adapter:
  - cd #x && apply_patch with a git reset --hard body: ALLOW even for code-reviewer.
  - cat #x with an apply_patch < p.txt body: ALLOW, which defeats the SEC-3 deny.
- Outside files_allowed, so it does not count toward this verdict. The orchestrator should open a protected High task to ignore openers inside comments and quotes. SEC-7 fix 2 closes the adapter-specific cd forms.

### SEC-9 (Info, CWE-636, conf 60)
- codex.mjs:201,208: a guard killed by the 20 s timeout fails open. I found no input above 20 s below the 100k cap (two quadratic patterns stayed under 3 s). Claude hooks behave the same way.
- Suggest: deny on ETIMEDOUT when the framework is enabled.

### Round-1 status
- SEC-1 fixed, verified through the CLI with CLAUDE_PROJECT_DIR unset: workdir parent + git reset --hard, workdir C:/ + rm -rf /, code-reviewer redirect, and cat p.txt | apply_patch all give deny. Codex runs the hook in request.cwd (command_runner.rs:284, pre_tool_use.rs:29-32).
- SEC-2 fixed on the Codex path (trailing dot, ~N, ::$DATA and verbatim prefix all deny). The pre-existing residual in guard-paths, which matches lexically for Claude Write/Edit, needs a separate protected task.
- SEC-3 fixed for the tested forms; it is still reachable via SEC-7 and SEC-8.
- SEC-4 still open; it needs a human-approved protected-paths task.
- SEC-5 and SEC-6 fixed (tests verified).

## Coverage statement
- Reviewed: the whole adapter, its tests, the data path into guard-bash and guard-paths, and the Codex source listed in scope_checked.
- References applied: OWASP baseline, input-validation.
- Not reviewed: a live Codex run, tree-sitter execution, remote environments, MCP, symlinks.

This review does not show the adapter is secure.
