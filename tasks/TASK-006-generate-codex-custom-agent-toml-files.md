---
id: TASK-006
title: Generate Codex custom agent TOML files
status: ready
agent: backend-engineer
skills: []
model_tier: coding
priority: p2
depends_on: ["TASK-004"]
files_allowed: ["scripts/lib/codex-agents.mjs", "tests/unit/codex-agents.test.mjs"]
files_excluded: []
review: ["code"]
validation:
  - cmd: node --test tests/unit/codex-agents.test.mjs
    expect: exit 0
acceptance:
  - Each agents/*.md yields one TOML with name, description and developer_instructions
  - model and model_reasoning_effort come from the tier resolver
  - Read-only roles disable features.shell_tool only where safe and say plainly that sandbox stays inherited
  - Output is deterministic and parses as valid TOML
max_retries: 2
attempts: 0
created: 2026-11-27
updated: 2026-11-27
---

## Objective

Generate one Codex custom agent TOML per framework agent.

## Context

- Required fields: name, description, developer_instructions; optional model, model_reasoning_effort, features.* flags (https://developers.openai.com/codex/agent-configuration/subagents).
- Custom agents inherit the parent's sandbox, approval, provider and MCP servers and cannot override them, so read-only roles are instructions only.
- Agent source: agents/*.md, access from config/agent-registry.json, tier from TASK-004 resolver.

## Steps

1. Create scripts/lib/codex-agents.mjs exporting buildCodexAgents(agents, registry, routing).
2. Name the file after the agent, with name equal to the filename.
3. Append a role note stating that sandbox is inherited.
4. Write unit tests, including TOML parse of every output.

## Blockers

Stop if the TOML for any agent cannot be parsed by a TOML parser; do not add a dependency, use a tiny serializer.

## Deliverables

- Files in files_allowed
- reports/handoffs/TASK-006.md
