---
id: TASK-009
title: Update orchestrator note and docs for Codex parallel mode
status: ready
agent: docs-writer
skills: []
model_tier: fast
priority: p2
depends_on: ["TASK-008"]
files_allowed:
  - docs/ide/**
  - README.md
  - config/tool-capabilities.json
  - skills/project-kickstarter/references/ide-compatibility.md
  - scripts/lib/export-ide.mjs
files_excluded: []
review: ["code"]
validation:
  - cmd: node scripts/validate.mjs
    expect: exit 0
  - cmd: node --test tests/unit/capabilities.test.mjs
    expect: exit 0
acceptance:
  - README no longer says Codex subagent files are not included
  - "Codex section lists remaining limits: no per-role sandbox, hook trust step, no ask decision"
  - smoke-test.md has Codex specific steps for agents, hooks and parallel spawn
  - tool-capabilities.json stays NOT_VERIFIED until the smoke test is run
max_retries: 2
attempts: 0
created: 2026-11-27
updated: 2026-11-27
---

## Objective

Update docs and the orchestrator note so Codex uses subagents, and state the remaining limits honestly.

## Context

- Remove 'Not included: Codex custom subagent files' and 'no parallel batches' claims in README.
- Remaining limits: no per-role sandbox, hooks need /hooks trust, no ask decision.
- Status in config/tool-capabilities.json stays NOT_VERIFIED until a human runs the Codex smoke test; a docs-writer agent cannot run Codex.

## Steps

1. Edit README Codex section and the comparison table.
2. Update DISPATCH_NOTE in the exporter for Codex.
3. Add Codex steps to docs/ide/smoke-test.md.
4. Run validate and capability tests.

## Blockers

Stop if a documented command was not executed; mark it not verified.

## Deliverables

- Files in files_allowed
- reports/handoffs/TASK-009.md
