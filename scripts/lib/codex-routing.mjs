// Codex model routing: framework tier -> capability slot (top, standard,
// fast) -> model slug. Slugs live only in the slot table in
// config/codex-routing.json, or in a project override in
// .claude/agent-framework.json: { "codex_models": { "<slot>": "<slug>" } }.
//
// A Codex agent without `model` inherits the parent's model, so an empty slot
// blocks instead of resolving.
//
// Independence: review and security use a different slot from the
// implementing tiers. When the top model is also the parent session's model,
// reviewers share it with the orchestrator and only their context is separate.
//
//   node scripts/lib/codex-routing.mjs check [--root dir] [--json]
//     exit 0: every slot has a slug; 1: a slot is empty; 2: bad config or usage
import { realpathSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { findProjectRoot, loadConfig, parseArgs, pluginFile, readJson } from "./project.mjs";
import { loadRouting } from "./registry.mjs";
import { RoutingBlockedError } from "./routing.mjs";

const SLOTS = ["top", "standard", "fast"];
const EFFORTS = ["minimal", "low", "medium", "high", "xhigh"];
// No whitespace or quotes: the slug is written into generated agent files.
const SLUG = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/;
const REVIEWING_TIERS = ["review", "security"];
const IMPLEMENTING_TIERS = ["coding", "ui"];

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isSlug = (v) => typeof v === "string" && v !== "inherit" && SLUG.test(v);

export function loadCodexRouting(path = pluginFile("config", "codex-routing.json")) {
  return readJson(path);
}

/** The project's `codex_models` override, unvalidated; {} when absent. */
export function loadCodexOverrides(root) {
  const value = root ? loadConfig(root).codex_models : undefined;
  return value === undefined ? {} : value;
}

function checkFields(entry, fields, where, errors) {
  if (!isObject(entry)) {
    errors.push(`${where}: must be an object`);
    return false;
  }
  for (const k of Object.keys(entry)) if (!fields.includes(k)) errors.push(`${where}: unknown field "${k}"`);
  for (const k of fields) if (!Object.hasOwn(entry, k)) errors.push(`${where}: missing field "${k}"`);
  return true;
}

/** Static check of a slot/tier table. Returns array of error strings. */
export function checkCodexRouting(table) {
  if (!isObject(table)) return ["routing table must be an object"];
  const errors = [];
  for (const k of Object.keys(table)) if (!["version", "notes", "slots", "tiers"].includes(k)) errors.push(`unknown top-level field "${k}"`);
  if (table.version !== 1) errors.push("version must be 1");

  if (!isObject(table.slots)) errors.push('"slots" must be an object');
  else {
    for (const name of SLOTS) if (!Object.hasOwn(table.slots, name)) errors.push(`slot "${name}" is not defined`);
    for (const [name, slot] of Object.entries(table.slots)) {
      if (!SLOTS.includes(name)) errors.push(`unknown slot "${name}"`);
      else if (checkFields(slot, ["model"], `slot "${name}"`, errors) && Object.hasOwn(slot, "model") && slot.model !== null && !isSlug(slot.model)) {
        errors.push(`slot "${name}": model ${JSON.stringify(slot.model)} is not a valid model slug`);
      }
    }
  }

  if (!isObject(table.tiers)) errors.push('"tiers" must be an object');
  else {
    const known = Object.keys(loadRouting().tiers);
    for (const name of known) if (!Object.hasOwn(table.tiers, name)) errors.push(`tier "${name}" is not defined`);
    for (const [name, tier] of Object.entries(table.tiers)) {
      if (!known.includes(name)) errors.push(`unknown tier "${name}"`);
      if (!checkFields(tier, ["slot", "effort"], `tier ${name}`, errors)) continue;
      if (Object.hasOwn(tier, "slot") && !SLOTS.includes(tier.slot)) errors.push(`tier ${name}: slot ${JSON.stringify(tier.slot)} must be one of ${SLOTS.join(", ")}`);
      if (Object.hasOwn(tier, "effort") && tier.effort !== null && !EFFORTS.includes(tier.effort)) errors.push(`tier ${name}: invalid effort ${JSON.stringify(tier.effort)}`);
    }
  }
  return errors;
}

function checkOverrides(overrides) {
  if (!isObject(overrides)) return ["codex_models must be an object of slot -> model slug"];
  const errors = [];
  for (const [name, model] of Object.entries(overrides)) {
    if (!SLOTS.includes(name)) errors.push(`codex_models: unknown slot "${name}" (slots: ${SLOTS.join(", ")})`);
    else if (!isSlug(model)) errors.push(`codex_models slot "${name}": value ${JSON.stringify(model)} is not a valid model slug`);
  }
  return errors;
}

function assertValid(table, overrides) {
  const tableErrors = checkCodexRouting(table);
  if (tableErrors.length) throw new Error(`invalid Codex routing table: ${tableErrors.join("; ")}`);
  const overrideErrors = checkOverrides(overrides);
  if (overrideErrors.length) throw new Error(`invalid project override: ${overrideErrors.join("; ")}`);
}

function slotModel(slot, table, overrides) {
  if (Object.hasOwn(overrides, slot)) return { model: overrides[slot], source: "project override" };
  const { model } = table.slots[slot];
  return { model, source: model === null ? "unset" : "slot table" };
}

/**
 * Resolve a framework tier for Codex.
 *  overrides: the project's `codex_models` map (see loadCodexOverrides)
 *  opts.table: slot/tier table; defaults to config/codex-routing.json
 *
 * Returns { tier, slot, model, effort, source }; effort null means "do not
 * set model_reasoning_effort". Throws RoutingBlockedError for an unknown tier
 * or an empty slot, and Error for an invalid table or override.
 */
export function resolveCodexTier(tier, overrides = {}, { table = loadCodexRouting() } = {}) {
  assertValid(table, overrides);
  if (typeof tier !== "string" || !Object.hasOwn(table.tiers, tier)) {
    throw new RoutingBlockedError(`unknown tier "${tier}" (tiers: ${Object.keys(table.tiers).join(", ")})`);
  }
  const { slot, effort } = table.tiers[tier];
  const { model, source } = slotModel(slot, table, overrides);
  if (model === null) {
    throw new RoutingBlockedError(`Codex slot "${slot}" has no model slug (needed by tier ${tier}); set slots.${slot}.model in config/codex-routing.json or codex_models.${slot} in .claude/agent-framework.json`);
  }
  return { tier, slot, model, effort, source };
}

/** Each slot with its effective slug and tiers, plus independence warnings. */
export function describeCodexSlots(overrides = {}, { table = loadCodexRouting() } = {}) {
  assertValid(table, overrides);
  const slots = SLOTS.map((slot) => ({
    slot,
    ...slotModel(slot, table, overrides),
    tiers: Object.keys(table.tiers).filter((t) => table.tiers[t].slot === slot),
  }));
  const modelOf = (tier) => slotModel(table.tiers[tier].slot, table, overrides).model;
  const warnings = [];
  for (const reviewer of REVIEWING_TIERS) {
    const model = modelOf(reviewer);
    const shared = IMPLEMENTING_TIERS.filter((t) => model !== null && modelOf(t) === model);
    if (shared.length) warnings.push(`tier ${reviewer} resolves to the same model as tier(s) ${shared.join(", ")} (${model}); independent review should use a different model`);
  }
  return { slots, warnings };
}

const USAGE = "usage: codex-routing.mjs check [--root dir] [--json]";

function main(argv) {
  const args = parseArgs(argv);
  if (args._.length !== 1 || args._[0] !== "check") {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  const { root: flag, json } = args.flags;
  if (flag !== undefined && !(typeof flag === "string" && statSync(flag, { throwIfNoEntry: false })?.isDirectory())) {
    throw new Error("--root needs a directory");
  }
  const { slots, warnings } = describeCodexSlots(loadCodexOverrides(flag ?? findProjectRoot()));
  const unset = slots.filter((s) => s.model === null).map((s) => s.slot);
  if (json) {
    process.stdout.write(JSON.stringify({ slots, unset, warnings }, null, 2) + "\n");
  } else {
    const width = Math.max(...slots.map((s) => (s.model ?? "(unset)").length));
    process.stdout.write([
      ...slots.map((s) => `${s.slot.padEnd(9)} ${(s.model ?? "(unset)").padEnd(width)}  ${s.source.padEnd(16)}  ${s.tiers.join(", ") || "-"}`),
      ...warnings.map((w) => `WARN  ${w}`),
      ...unset.map((s) => `ERROR slot "${s}" has no model slug`),
      ...(unset.length ? [] : ["OK: every slot has a model slug"]),
    ].join("\n") + "\n");
  }
  return unset.length ? 1 : 0;
}

function invokedDirectly() {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`codex-routing.mjs: ${e.message}\n`);
    process.exitCode = 2;
  }
}
