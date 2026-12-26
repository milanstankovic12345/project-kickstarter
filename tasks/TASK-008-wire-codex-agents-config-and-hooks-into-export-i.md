---
id: TASK-008
title: Wire Codex agents, config and hooks into export-ide
status: ready
agent: backend-engineer
skills: []
model_tier: coding
priority: p2
depends_on: ["TASK-006", "TASK-007"]
files_allowed: ["scripts/lib/export-ide.mjs", "scripts/export-ide.mjs", "tests/unit/export-ide.test.mjs", "tests/integration/export-ide.test.mjs"]
files_excluded: []
review: ["architecture"]
validation:
  - cmd: node --test tests/unit/export-ide.test.mjs tests/integration/export-ide.test.mjs
    expect: exit 0
  - cmd: node scripts/run-tests.mjs
    expect: exit 0
acceptance:
  - export-ide codex writes .codex/agents/*.toml, .codex/config.toml section and .codex/hooks.json
  - ADAPTER_VERSION for codex is bumped and re-export is idempotent
  - User-modified files are never overwritten, a proposal is written and exit code is 3
  - opencode and cursor exports are unchanged
max_retries: 2
attempts: 0
created: 2026-11-27
updated: 2026-11-27
---

## Objective

Integrate the Codex generators into the export-ide codex target.

## Context

- Touch only the codex branch of buildDesired in scripts/lib/export-ide.mjs; opencode shares .agents/skills and AGENTS.md and must not change.
- Bump ADAPTER_VERSION.codex and keep the user-modified-file proposal behaviour (exit 3).

## Steps

1. Call the new generators for target codex.
2. Add files under .codex/ with kinds agent-toml, config and hooks.
3. Bump ADAPTER_VERSION and update tests.
4. Run the full suite.

## Blockers

Stop if an existing cursor, copilot or opencode export test changes output.

## Deliverables

- Files in files_allowed
- reports/handoffs/TASK-008.md
