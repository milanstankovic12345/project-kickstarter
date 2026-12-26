---
id: TASK-007
title: Generate Codex config.toml agents section and hooks.json
status: ready
agent: backend-engineer
skills: []
model_tier: coding
priority: p2
depends_on: ["TASK-004", "TASK-005"]
files_allowed: ["scripts/lib/codex-config.mjs", "tests/unit/codex-config.test.mjs"]
files_excluded: []
review: ["security"]
validation:
  - cmd: node --test tests/unit/codex-config.test.mjs
    expect: exit 0
acceptance:
  - agents.max_concurrent_threads_per_session equals concurrency.max_parallel from defaults
  - hooks.json registers PreToolUse for Bash and apply_patch plus SessionStart with git-root based commands and a commandWindows override
  - Existing user config.toml content is preserved inside a marked section
  - Output notes that hooks must be trusted once via /hooks
max_retries: 2
attempts: 0
created: 2026-11-27
updated: 2026-11-27
---

## Objective

Generate the Codex project config.toml section and hooks.json for the framework.

## Context

- [agents] max_concurrent_threads_per_session maps to concurrency.max_parallel in config/defaults.json.
- Hooks live in .codex/hooks.json or inline in config.toml; do not use both in one layer, Codex warns (https://developers.openai.com/codex/hooks).
- Use git-root based commands and a commandWindows override; this repo is developed on Windows.
- Non-managed hooks need a one-time review in /hooks, and untrusted projects do not load project hooks.

## Steps

1. Create scripts/lib/codex-config.mjs with buildCodexConfigSection and buildCodexHooks.
2. Wrap the config section in comment markers so user content is preserved.
3. Register PreToolUse (Bash, apply_patch) and SessionStart; output the trust note.
4. Write unit tests.

## Blockers

Stop if TOML markers cannot round-trip a pre-existing config.toml.

## Deliverables

- Files in files_allowed
- reports/handoffs/TASK-007.md
