---
task: TASK-005
kind: security
reviewer: security-reviewer
model: claude-opus-5-5
round: 3
verdict: approve_with_notes
scope_checked: [hooks/adapters/codex.mjs, tests/unit/codex-hook-adapter.test.mjs, reports/handoffs/TASK-005.md, hooks/guard-paths.mjs, hooks/lib/bash-rules.mjs, hooks/lib/common.mjs, "openai/codex rust-v0.172.0 apply-patch streaming_parser.rs and parser.rs", "node --test (34/34 pass)", "handle() probes with real guards, main and backend-engineer, no writes", "bash semantics of bypass forms with a stand-in function"]
not_checked: [live Codex session, "tree-sitter parse of accepted opener forms (inferred)", "Codex arg0 apply_patch alias on the shell PATH (from round 2)", "PowerShell forms (not run)", remote environments, MCP/write_stdin, symlinks/junctions, "real 20 s guard timeout"]
findings:
  - {id: SEC-1, severity: high, title: "exec_command workdir outside project disabled all guards", location: "hooks/adapters/codex.mjs:161", confidence: 90, status: fixed, verified: true, acceptance_ref: null}
  - {id: SEC-2, severity: high, title: "Windows alias spellings in patch paths skip protected-path rules", location: "hooks/adapters/codex.mjs:172", confidence: 85, status: fixed, verified: true, acceptance_ref: null}
  - {id: SEC-3, severity: medium, title: "Shell apply_patch without heredoc not path-checked", location: "hooks/adapters/codex.mjs:101", confidence: 70, status: fixed, verified: true, acceptance_ref: null}
  - {id: SEC-4, severity: medium, title: "Codex adapter and .codex config are not protected paths", location: "config/protected-paths.json:50", confidence: 90, status: open, verified: true, acceptance_ref: null}
  - {id: SEC-5, severity: low, title: "Per-path guard spawns could exceed hook timeout", location: "hooks/adapters/codex.mjs:196", confidence: 60, status: fixed, verified: true, acceptance_ref: null}
  - {id: SEC-6, severity: info, title: "Deny with empty reason is not a block in Codex", location: "hooks/adapters/codex.mjs:218", confidence: 80, status: fixed, verified: true, acceptance_ref: null}
  - {id: SEC-7, severity: high, title: "Non-intercepted shell form accepted as intercepted; dash heredoc tab stripping hides patch headers", location: "hooks/adapters/codex.mjs:67", confidence: 80, status: fixed, verified: true, acceptance_ref: null}
  - {id: SEC-8, severity: info, title: "Pre-existing: heredoc opener inside comment or open quote hides executed lines from guard-bash", location: "hooks/lib/bash-rules.mjs:117", confidence: 90, status: open, verified: true, acceptance_ref: null}
  - {id: SEC-9, severity: info, title: "Guard timeout fails open", location: "hooks/adapters/codex.mjs:264", confidence: 60, status: fixed, verified: true, acceptance_ref: null}
  - {id: SEC-10, severity: low, title: "Shell apply_patch detection bypassed by quote-split names, expansion, eval and a heredoc terminator line", location: "hooks/adapters/codex.mjs:102", confidence: 85, status: open, verified: true, acceptance_ref: null}
  - {id: SEC-11, severity: info, title: "Pre-existing: guard-bash allows plain shell writes to ask-protected paths", location: "hooks/lib/bash-rules.mjs:296", confidence: 95, status: open, verified: true, acceptance_ref: null}
---

## Findings

Attacker: the Codex agent (misbehaving or prompt-injected). Probes used handle() with the real guards on this repo, platform linux, as main and as backend-engineer.

### SEC-7 (High): fixed, verified
- The round-2 body (TAB-led Add File .env and Update File .claude/settings.json after an Update hunk) sent through a dash heredoc is denied, with and without a leading cd src. Paths from the raw and the tab-stripped reading are both checked.
- An empty quoted cd dir, a cd dir starting with #, and an NBSP-only first line are now non-intercepted and denied.
- Parser parity checked in streaming_parser.rs: update-hunk headers use trim_end only and other non-space/+/- lines are errors, matching keepStart.

### SEC-9 (Info): fixed, verified by unit test. A real 20 s timeout was not reproduced.

### SEC-10 (Low, CWE-184, OWASP A01, conf 85)
- codex.mjs:102 gates on the raw text matching apply_?patch; codex.mjs:135 checks patch paths only when the literal word apply_patch appears.
- ALLOW for each of these, and bash runs apply_patch in each (confirmed with a stand-in function):
  1. name split by an empty single-quote pair, stdin from /tmp/p.txt
  2. apply in double quotes followed by _patch, stdin from /tmp/p.txt
  3. form 1 with an inline quoted heredoc adding .env (no path check runs)
  4. p=apply then the braced variable followed by _patch
  5. eval apply_patch with an escaped stdin redirect
  6. exec with stdin from /tmp/p.txt; a colon command whose comment holds a heredoc opener with delimiter apply_patch; an empty line; apply_patch. heredocs() consumes the last line as the terminator, bash runs it. This defeats the handoff claim that the adapter part of SEC-8 is closed.
  - PowerShell analogues (backtick escape in the name, concatenation invoked with &) are reasoned, not run.
- Impact: unchecked patch to any path, skipping subagent_deny, the ask list and the files_allowed scope.
- Why Low: per SEC-11, plain cp reaches the same targets unguarded. Raise to Medium once SEC-11 is fixed.
- Fix: run the gate and the mention test on a copy with quotes, backslashes and backticks removed; treat a heredoc delimiter matching PATCH_PROGRAM as a command; treat eval as a wrapper; document that variable indirection is out of reach.
- Test: forms 1, 2, 3, 5 and 6 each give deny.

### SEC-11 (Info here; pre-existing, outside files_allowed; CWE-284, conf 95)
- guard-bash allows cp /tmp/x to .claude/settings.json and hooks/guard-bash.mjs for main, cp to a quote-split .env for main, and cp to a quote-split tasks/TASK-001-x.md or an out-of-scope file for backend-engineer.
- Shell writes are checked only against PROTECTED_TARGET (subagents), risk-acceptances.md and readOnly, never against the protected-paths ask list or files_allowed. The adapter shell-side checks are defense in depth, not a boundary.
- Orchestrator: decide whether shell writes to ask-protected paths are in the threat model; if so, open a protected bash-rules task.

### Still open, outside files_allowed
- SEC-4 (Medium): protected-paths entries for hooks/adapters/**, .codex/hooks.json, .codex/config.toml, .codex/agents/**. Needs a human-approved protected task.
- SEC-8 (guard-bash part): heredoc opener after # or inside a quote. Needs a protected task.

## Coverage statement
- Reviewed: the whole adapter after round 3, its 34 tests (pass), the data path into guard-bash and guard-paths, and Codex update-hunk header parsing.
- References: OWASP baseline, input-validation.
- Not reviewed: live Codex, tree-sitter execution, the Codex PATH alias (from round 2), PowerShell execution, MCP and write_stdin, symlinks, a real guard timeout.
- This review does not show the adapter is secure; no open Critical or High finding remains in files_allowed for the forms tested.
