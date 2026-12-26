---
id: TASK-004
title: Add model-agnostic Codex tier-to-slot routing
status: blocked
agent: backend-engineer
skills: []
model_tier: coding
priority: p2
depends_on: []
files_allowed: ["config/codex-routing.json", "scripts/lib/codex-routing.mjs", "tests/unit/codex-routing.test.mjs"]
files_excluded: []
review: ["code"]
validation:
  - cmd: node --test tests/unit/codex-routing.test.mjs
    expect: exit 0
  - cmd: node scripts/validate.mjs
    expect: exit 0
acceptance:
  - Tiers map to three capability slots (top, standard, fast), never to model names
  - reasoning, review and security use top with high effort; coding and ui use standard with high effort; fast uses fast
  - The only place a Codex model slug appears is the slot table in config/codex-routing.json or a project override
  - A slot with no slug makes the resolver fail with a message naming the slot, instead of guessing or inheriting the parent model
  - Changing a slug in the slot table requires no code change, and a test proves it
max_retries: 2
attempts: 0
created: 2026-11-27
updated: 2026-11-30
blocked_reason: "handoff not saved: bash guard denied the implementer's save (likely CR-5 false positive); needs a human to save it or decide"
---

## Objective

Route framework tiers to Codex models through three capability slots, so a model rename at OpenAI is a one-line config change.

## Context

- Human decision (2026-11-27): do not depend on current model names. The strongest available model with high effort for reasoning, review and security; the model below it with high effort for coding and ui; the fast model for least important tasks.
- Codex agent TOML takes `model` and `model_reasoning_effort` (https://developers.openai.com/codex/agent-configuration/subagents). Without them an agent inherits the parent model, so an empty slot must never silently inherit.
- Slots: `top` (currently GPT-6.2 Astra), `standard` (currently gpt-6.2-sol), `fast` (currently gpt-6-luna). The docs confirm the slugs gpt-6.2-sol and gpt-6-luna; the exact slug for Astra is not in the pages read.
- Source tiers: config/model-routing.json (reasoning, coding, fast, review, security, ui). Keep review and security on a different slot or model than the implementer where possible; document the case where top equals the parent model.
- Project override lives in .claude/agent-framework.json under a `codex_models` key.

## Steps

1. Add config/codex-routing.json: tier -> { slot, effort } and slot -> { model: null }.
2. Add scripts/lib/codex-routing.mjs: resolveCodexTier(tier, overrides) with strict validation and a clear error for an empty slot.
3. Add a `check` command that lists each slot, its slug and which tiers use it, to make renames easy to review.
4. Unit tests: every tier, unset slot, override, and renaming a slug without code changes.

## Blockers

Stop if the Astra slug is still unknown at implementation time: leave that slot null and report it, do not guess.

## Deliverables

- config/codex-routing.json, scripts/lib/codex-routing.mjs, tests
- reports/handoffs/TASK-004.md
