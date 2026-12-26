---
id: TASK-005
title: Add Codex hook adapter reusing existing guards
status: done
agent: backend-engineer
skills: []
model_tier: coding
priority: p2
depends_on: []
files_allowed: ["hooks/adapters/codex.mjs", "tests/unit/codex-hook-adapter.test.mjs"]
files_excluded: []
review: ["security"]
validation:
  - cmd: node --test tests/unit/codex-hook-adapter.test.mjs
    expect: exit 0
acceptance:
  - PreToolUse Bash payload is translated and guard-bash decisions come back as permissionDecision deny
  - apply_patch payload paths are extracted and checked by guard-paths
  - An ask decision is turned into deny with a message because Codex does not support ask
  - Adapter fails open on malformed input without a stack trace
max_retries: 2
attempts: 2
created: 2026-11-27
updated: 2026-11-30
blocked_reason: null
---

## Objective

Provide a Codex hook adapter that runs the existing guard-bash and guard-paths unchanged.

## Context

- Contract (https://developers.openai.com/codex/hooks): command hooks get JSON on stdin with tool_name, tool_input, cwd, permission_mode.
- Bash and apply_patch both use tool_input.command; apply_patch hook input still reports tool_name apply_patch, so patch text must be parsed for file paths.
- Deny output: hookSpecificOutput.permissionDecision=deny with permissionDecisionReason, or exit code 2 with stderr. permissionDecision=ask is parsed but unsupported and the call continues, so ask must be converted to deny.
- Model on hooks/adapters/cursor.mjs and fail open on malformed input.

## Steps

1. Create hooks/adapters/codex.mjs with toClaude and fromClaude translators.
2. Parse apply_patch headers (Add/Update/Delete File) into paths for guard-paths.
3. Spawn the unchanged guards and translate their answer.
4. Write unit tests, including the ask-to-deny case and malformed input.

## Blockers

Stop if the apply_patch command format cannot be parsed reliably from documentation; record the sample you used.

## Deliverables

- Files in files_allowed
- reports/handoffs/TASK-005.md
