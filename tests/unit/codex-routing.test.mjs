import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { tempProject, cleanup, write, run, REPO } from "../helpers.mjs";
import {
  loadCodexRouting,
  loadCodexOverrides,
  checkCodexRouting,
  describeCodexSlots,
  resolveCodexTier,
} from "../../scripts/lib/codex-routing.mjs";
import { RoutingBlockedError } from "../../scripts/lib/routing.mjs";
import { loadRouting } from "../../scripts/lib/registry.mjs";

// Tests use made-up slugs only, so renaming a real model never touches them.
const SCRIPT = "scripts/lib/codex-routing.mjs";
const SLOTS = ["top", "standard", "fast"];
const EXPECTED = {
  reasoning: { slot: "top", effort: "high" },
  coding: { slot: "standard", effort: "high" },
  fast: { slot: "fast", effort: null },
  review: { slot: "top", effort: "high" },
  security: { slot: "top", effort: "high" },
  ui: { slot: "standard", effort: "high" },
};
const FILLED = { top: "test-model-top", standard: "test-model-standard", fast: "test-model-fast" };

function table(models = FILLED) {
  const t = structuredClone(loadCodexRouting());
  for (const slot of SLOTS) t.slots[slot].model = models[slot] ?? null;
  return t;
}

function projectWith(codexModels) {
  return tempProject({ ".claude/agent-framework.json": JSON.stringify({ version: 1, codex_models: codexModels }) });
}

test("shipped table is valid, covers every framework tier and uses exactly three slots", () => {
  const shipped = loadCodexRouting();
  assert.deepEqual(checkCodexRouting(shipped), []);
  assert.deepEqual(Object.keys(shipped.tiers).sort(), Object.keys(loadRouting().tiers).sort());
  assert.deepEqual(Object.keys(shipped.slots).sort(), [...SLOTS].sort());
  assert.deepEqual(shipped.tiers, EXPECTED);
});

test("every tier resolves to its slot, effort and that slot's slug", () => {
  for (const [tier, want] of Object.entries(EXPECTED)) {
    assert.deepEqual(resolveCodexTier(tier, {}, { table: table() }), {
      tier, slot: want.slot, model: FILLED[want.slot], effort: want.effort, source: "slot table",
    });
  }
});

test("unknown tier is blocked, including object prototype names", () => {
  for (const tier of ["nope", "", "constructor", "__proto__", "toString", undefined, null, 3]) {
    assert.throws(() => resolveCodexTier(tier, {}, { table: table() }), (e) => e instanceof RoutingBlockedError && /unknown tier/.test(e.reason), String(tier));
  }
});

test("a slot with no slug is blocked with a message naming the slot; other slots still resolve", () => {
  for (const empty of SLOTS) {
    const t = table({ ...FILLED, [empty]: null });
    for (const [tier, want] of Object.entries(EXPECTED)) {
      if (want.slot === empty) {
        assert.throws(() => resolveCodexTier(tier, {}, { table: t }), (e) => e instanceof RoutingBlockedError && e.reason.includes(`slot "${empty}"`) && e.reason.includes("codex_models"));
      } else {
        assert.equal(resolveCodexTier(tier, {}, { table: t }).model, FILLED[want.slot]);
      }
    }
  }
});

test("project override fills an empty slot and wins over the table", () => {
  const t = table({ standard: "test-model-standard" });
  const r = resolveCodexTier("review", { top: "override-top" }, { table: t });
  assert.equal(r.model, "override-top");
  assert.equal(r.source, "project override");
  assert.equal(resolveCodexTier("coding", { standard: "override-standard" }, { table: t }).model, "override-standard");
  assert.equal(resolveCodexTier("coding", { top: "override-top" }, { table: t }).source, "slot table");
});

test("invalid overrides are rejected, never ignored", () => {
  const cases = [
    [null, /codex_models must be an object/],
    ["test-model", /codex_models must be an object/],
    [["test-model"], /codex_models must be an object/],
    [{ premium: "x" }, /unknown slot "premium"/],
    [{ coding: "x" }, /unknown slot "coding"/],
    [JSON.parse('{"__proto__":"x"}'), /unknown slot "__proto__"/],
    [{ top: "" }, /slot "top": .*not a valid model slug/],
    [{ top: null }, /slot "top": .*not a valid model slug/],
    [{ top: 5 }, /slot "top": .*not a valid model slug/],
    [{ top: { model: "x" } }, /slot "top": .*not a valid model slug/],
    [{ top: "Display Name With Spaces" }, /not a valid model slug/],
    [{ top: 'x"\nsandbox_mode = "y' }, /not a valid model slug/],
    [{ top: "x".repeat(101) }, /not a valid model slug/],
    [{ top: "inherit" }, /not a valid model slug/],
  ];
  for (const [overrides, message] of cases) {
    assert.throws(() => resolveCodexTier("coding", overrides, { table: table() }), message, JSON.stringify(overrides));
  }
});

test("strict table validation: no model names on tiers, no unknown slots, fields or efforts", () => {
  const cases = [
    [(t) => { t.tiers.coding.model = "test-model"; }, /tier coding: unknown field "model"/],
    [(t) => { t.tiers.coding.slot = "test-model"; }, /tier coding: slot "test-model" must be one of top, standard, fast/],
    [(t) => { t.tiers.coding.effort = "extreme"; }, /tier coding: invalid effort "extreme"/],
    [(t) => { delete t.tiers.coding.effort; }, /tier coding: missing field "effort"/],
    [(t) => { delete t.tiers.review; }, /tier "review" is not defined/],
    [(t) => { t.tiers.extra = { slot: "top", effort: "high" }; }, /unknown tier "extra"/],
    [(t) => { t.tiers.coding = null; }, /tier coding: must be an object/],
    [(t) => { delete t.slots.fast; }, /slot "fast" is not defined/],
    [(t) => { t.slots.turbo = { model: null }; }, /unknown slot "turbo"/],
    [(t) => { t.slots.top.fallback = "x"; }, /slot "top": unknown field "fallback"/],
    [(t) => { t.slots.top = {}; }, /slot "top": missing field "model"/],
    [(t) => { t.slots.top = "x"; }, /slot "top": must be an object/],
    [(t) => { t.slots.top.model = ""; }, /slot "top": .*not a valid model slug/],
    [(t) => { t.surprise = 1; }, /unknown top-level field "surprise"/],
    [(t) => { t.version = 2; }, /version must be 1/],
    [(t) => { delete t.tiers; }, /"tiers" must be an object/],
    [(t) => { delete t.slots; }, /"slots" must be an object/],
  ];
  for (const [mutate, message] of cases) {
    const t = table();
    mutate(t);
    assert.match(checkCodexRouting(t).join("\n"), message);
    assert.throws(() => resolveCodexTier("coding", {}, { table: t }), message);
  }
  assert.match(checkCodexRouting(null).join("\n"), /must be an object/);
});

test("a missing or malformed slot table fails loudly, naming the file", (t) => {
  const root = tempProject({ "broken.json": "{ nope" });
  t.after(() => cleanup(root));
  assert.throws(() => loadCodexRouting(join(root, "broken.json")), /Invalid JSON in .*broken\.json/);
  assert.throws(() => loadCodexRouting(join(root, "absent.json")), /absent\.json/);
});

test("project overrides are read from .claude/agent-framework.json under codex_models", (t) => {
  const root = projectWith({ top: "override-top" });
  const bare = tempProject();
  t.after(() => { cleanup(root); cleanup(bare); });
  assert.deepEqual(loadCodexOverrides(root), { top: "override-top" });
  assert.deepEqual(loadCodexOverrides(bare), {});
  assert.deepEqual(loadCodexOverrides(null), {});
  // An explicit null is a mistake to report, not an absent key.
  write(bare, ".claude/agent-framework.json", JSON.stringify({ version: 1, codex_models: null }));
  assert.throws(() => resolveCodexTier("coding", loadCodexOverrides(bare), { table: table() }), /codex_models must be an object/);
});

test("renaming a slug is a config-only change: unchanged code picks up the new name", async (t) => {
  // Copy the shipped code and config, then edit only the JSON file.
  const root = tempProject();
  t.after(() => cleanup(root));
  cpSync(join(REPO, "scripts", "lib"), join(root, "scripts", "lib"), { recursive: true });
  cpSync(join(REPO, "config"), join(root, "config"), { recursive: true });
  const file = join(root, "config", "codex-routing.json");
  const copy = await import(pathToFileURL(join(root, SCRIPT)).href);
  const rename = (slug) => {
    const data = JSON.parse(readFileSync(file, "utf8"));
    data.slots.standard.model = slug;
    writeFileSync(file, JSON.stringify(data, null, 2));
  };
  rename("old-name");
  assert.equal(copy.resolveCodexTier("coding").model, "old-name");
  rename("brand-new-name");
  assert.equal(copy.resolveCodexTier("coding").model, "brand-new-name");
  assert.equal(copy.resolveCodexTier("ui").model, "brand-new-name");
});

test("no shipped slug appears in the resolver source, the tier table or the notes", () => {
  const shipped = loadCodexRouting();
  const slugs = Object.values(shipped.slots).map((s) => s.model).filter(Boolean);
  const source = readFileSync(join(REPO, SCRIPT), "utf8");
  const { slots, ...rest } = shipped;
  for (const slug of slugs) {
    assert.ok(!source.includes(slug), `${slug} hardcoded in ${SCRIPT}`);
    assert.ok(!JSON.stringify(rest).includes(slug), `${slug} outside the slot table`);
  }
  assert.doesNotMatch(source, /gpt-/i);
  assert.doesNotMatch(JSON.stringify(rest), /gpt-/i);
});

test("describeCodexSlots lists each slot, its slug, source and the tiers that use it", () => {
  const { slots, warnings } = describeCodexSlots({ top: "override-top" }, { table: table() });
  assert.deepEqual(slots, [
    { slot: "top", model: "override-top", source: "project override", tiers: ["reasoning", "review", "security"] },
    { slot: "standard", model: "test-model-standard", source: "slot table", tiers: ["coding", "ui"] },
    { slot: "fast", model: "test-model-fast", source: "slot table", tiers: ["fast"] },
  ]);
  assert.deepEqual(warnings, []);
  assert.equal(describeCodexSlots({}, { table: table({}) }).slots[0].source, "unset");
});

test("warns when review or security share a model with the implementer", () => {
  const { warnings } = describeCodexSlots({ top: "same-model", standard: "same-model" }, { table: table() });
  assert.match(warnings.join("\n"), /review.*same model as.*coding/);
  assert.match(warnings.join("\n"), /security.*same model as.*coding/);
});

test("check CLI: exit 0 and a listing when every slot is set", (t) => {
  const root = projectWith(FILLED);
  t.after(() => cleanup(root));
  const r = run(SCRIPT, ["check", "--root", root]);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /top\s+test-model-top\s+.*reasoning, review, security/);
  assert.match(r.stdout, /standard\s+test-model-standard\s+.*coding, ui/);
  assert.match(r.stdout, /OK/);
  const j = run(SCRIPT, ["check", "--root", root, "--json"]);
  assert.equal(j.code, 0, j.stderr);
  assert.deepEqual(JSON.parse(j.stdout).unset, []);
});

test("check CLI: reports unset slots with exit 1", () => {
  // The shipped table may or may not have every slug yet; the exit code must match it.
  const unset = Object.entries(loadCodexRouting().slots).filter(([, s]) => !s.model).map(([name]) => name);
  const root = tempProject();
  try {
    const r = run(SCRIPT, ["check", "--root", root, "--json"]);
    assert.equal(r.code, unset.length ? 1 : 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout).unset, unset);
    const text = run(SCRIPT, ["check", "--root", root]);
    for (const slot of unset) assert.ok(text.stdout.includes(`slot "${slot}" has no model slug`), text.stdout);
  } finally {
    cleanup(root);
  }
});

test("check CLI: invalid override, broken project config and bad usage exit 2 without a stack trace", (t) => {
  const bad = projectWith({ premium: "x" });
  const broken = tempProject();
  write(broken, ".claude/agent-framework.json", "{ nope");
  t.after(() => { cleanup(bad); cleanup(broken); });
  for (const [args, message] of [
    [["check", "--root", bad], /unknown slot "premium"/],
    [["check", "--root", broken], /Invalid JSON/],
    [["check", "--root"], /--root needs a directory/],
    [["check", "--root", join(bad, "no-such-dir")], /--root needs a directory/],
    [["bogus"], /usage/],
  ]) {
    const r = run(SCRIPT, args);
    assert.equal(r.code, 2, `${args.join(" ")}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, message);
    assert.doesNotMatch(r.stderr, /\n\s+at /);
  }
});
