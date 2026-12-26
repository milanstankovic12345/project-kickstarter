// Codex hook adapter. The end-to-end cases run the real, unchanged guards.
//
// Patch samples follow the apply_patch grammar in openai/codex
// codex-rs/apply-patch/src/{parser,streaming_parser}.rs (tag rust-v0.172.0);
// the hook contract is https://developers.openai.com/codex/hooks, where
// apply_patch puts the raw patch text in tool_input.command.
import test from "node:test";
import assert from "node:assert/strict";
import { basename, dirname, join, parse } from "node:path";
import { toClaude, fromClaude, handle, patchPaths, runGuard, guardEnv, windowsAlias } from "../../hooks/adapters/codex.mjs";
import { tempProject, cleanup, run, write } from "../helpers.mjs";

// The guards prefer CLAUDE_PROJECT_DIR over the payload cwd; drop an
// inherited value so every case is judged against its own temp project.
delete process.env.CLAUDE_PROJECT_DIR;

const ADAPTER = "hooks/adapters/codex.mjs";

const patch = (...body) => ["*** Begin Patch", ...body, "*** End Patch"].join("\n");
const update = (file) => [`*** Update File: ${file}`, "@@", "-old", "+new"];

const bashInput = (cwd, command, extra = {}) => ({ hook_event_name: "PreToolUse", permission_mode: "default", tool_name: "Bash", tool_input: { command }, cwd, ...extra });
const patchInput = (cwd, command, extra = {}) => ({ ...bashInput(cwd, command, extra), tool_name: "apply_patch" });

function withProject(fn, opts) {
  const dir = tempProject({}, opts);
  try { return fn(dir); } finally { cleanup(dir); }
}

/** Run the adapter as Codex does: JSON on stdin, answer on stdout, process cwd = session cwd. */
function codex(input, { session = input?.cwd } = {}) {
  const r = run(ADAPTER, [], { cwd: typeof session === "string" ? session : undefined, input: typeof input === "string" ? input : JSON.stringify(input) });
  assert.equal(r.code, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /\n\s+at /, "no stack trace");
  return { ...r, out: r.stdout.trim() ? JSON.parse(r.stdout) : null };
}

function assertDeny(out, reason, label) {
  assert.equal(out?.hookSpecificOutput?.hookEventName, "PreToolUse", label);
  assert.equal(out.hookSpecificOutput.permissionDecision, "deny", label);
  assert.match(out.hookSpecificOutput.permissionDecisionReason, reason, label);
}

test("parses Add, Update, Delete and Move to headers into paths", () => {
  const p = patch("*** Add File: src/add.js", "+x", "*** Delete File: src/gone.js", "*** Update File: src/old.js", "*** Move to: src/new.js", "@@", "-a", "+b");
  assert.deepEqual(patchPaths(p), ["src/add.js", "src/gone.js", "src/old.js", "src/new.js"]);
});

test("parses headers as leniently as Codex does (padding, CRLF)", () => {
  const p = "  *** Begin Patch  \r\n   *** Add File: a.txt  \r\n+hi\r\n\t*** Delete File: b.txt\r\n*** End Patch\r\n";
  assert.deepEqual(patchPaths(p), ["a.txt", "b.txt"]);
  assert.deepEqual(patchPaths(patch("*** Add File: .env\u0085", "+x")), [".env"]);
});

test("does not treat patch content lines as headers", () => {
  const added = patch("*** Add File: docs/a.md", "+*** Delete File: .env");
  assert.deepEqual(patchPaths(added), ["docs/a.md"]);
  const context = patch("*** Update File: docs/b.md", "@@", " *** Delete File: .env", "-*** Add File: .env", "+x");
  assert.deepEqual(patchPaths(context), ["docs/b.md"]);
});

test("toClaude maps Bash and apply_patch payloads to guard checks", () => {
  assert.deepEqual(toClaude(bashInput("/p", "ls", { agent_type: "code-reviewer" })), [
    { guard: "guard-bash.mjs", payload: { tool_name: "Bash", tool_input: { command: "ls" }, cwd: "/p", agent_type: "code-reviewer" } },
  ]);
  assert.deepEqual(toClaude(patchInput("/p", patch("*** Add File: a.js", "+1", "*** Delete File: b.js"))), [
    { guard: "guard-paths.mjs", payload: { tool_name: "Write", tool_input: { file_path: "a.js" }, cwd: "/p" } },
    { guard: "guard-paths.mjs", payload: { tool_name: "Write", tool_input: { file_path: "b.js" }, cwd: "/p" } },
  ]);
});

test("fromClaude passes deny, turns ask into deny and stays silent on allow", () => {
  const guard = (permissionDecision) => ({ hookSpecificOutput: { permissionDecision, permissionDecisionReason: "why" } });
  assertDeny(fromClaude(guard("deny")), /^why$/);
  assertDeny(fromClaude(guard("ask")), /why.*cannot ask.*user/s);
  for (const out of [guard("allow"), {}, null, undefined]) assert.equal(fromClaude(out), null);
});

test("denies a catastrophic Bash command through guard-bash", () => withProject((dir) => {
  assertDeny(codex(bashInput(dir, "rm -rf /")).out, /project-kickstarter guard: blocked/);
}));

test("turns a guard-bash ask into deny with an explanation", () => withProject((dir) => {
  assertDeny(codex(bashInput(dir, "git reset --hard")).out, /git reset --hard.*cannot ask/s);
}));

test("says nothing for a harmless command or patch", () => withProject((dir) => {
  assert.equal(codex(bashInput(dir, "ls -la")).stdout, "");
  assert.equal(codex(patchInput(dir, patch(...update("src/app.js")))).stdout, "");
}));

test("denies apply_patch touching a protected path, whichever operation names it", () => withProject((dir) => {
  const cases = [
    patch("*** Add File: .env", "+K=1"),
    patch(...update(".claude/settings.json")),
    patch("*** Delete File: hooks/hooks.json"),
    patch("*** Update File: src/a.js", "*** Move to: .env", "@@", "-a", "+b"),
    patch(...update("src/ok.js"), "*** Add File: certs/server.pem", "+x"),
  ];
  for (const p of cases) assertDeny(codex(patchInput(dir, p)).out, /is protected.*cannot ask/s);
}));

test("applies subagent rules using agent_type (read-only, outside project)", () => withProject((dir) => {
  assertDeny(codex(patchInput(dir, patch(...update("src/a.js")), { agent_type: "code-reviewer" })).out, /read-only/);
  assertDeny(codex(patchInput(dir, patch("*** Add File: ../escape.txt", "+x"), { agent_type: "implementer" })).out, /outside the project/);
}));

test("checks patch paths when apply_patch is run through the shell", () => withProject((dir) => {
  const heredoc = (prefix, p) => `${prefix}apply_patch <<'EOF'\n${p}\nEOF\n`;
  assertDeny(codex(bashInput(dir, heredoc("", patch("*** Add File: .env", "+K=1")))).out, /\.env is protected/);
  assertDeny(codex(bashInput(dir, heredoc("cd .claude && ", patch(...update("settings.json"))))).out, /\.claude\/settings\.json is protected/);
  // Leaving the project with cd must not move the guard to another root.
  assertDeny(codex(bashInput(dir, heredoc("cd .. && ", patch("*** Add File: x.txt", "+x")), { agent_type: "implementer" })).out, /outside the project/);
  assert.equal(codex(bashInput(dir, heredoc("", patch(...update("src/a.js"))))).stdout, "");
}));

test("is a no-op in a project without the framework", () => withProject((dir) => {
  assert.equal(codex(patchInput(dir, patch("*** Add File: .env", "+K=1"))).stdout, "");
  assert.equal(codex(bashInput(dir, "rm -rf /")).stdout, "");
}, { framework: false }));

test("fails open without a stack trace on malformed input", () => {
  const inputs = [
    "not json",
    "",
    "null",
    "[]",
    '"text"',
    "{}",
    { tool_name: "Bash" },
    { tool_name: "Bash", tool_input: null },
    { tool_name: "Bash", tool_input: { command: 42 } },
    { tool_name: "Bash", tool_input: { command: ["rm", "-rf", "/"] } },
    { tool_name: "apply_patch", tool_input: { command: "no headers here" } },
    { tool_name: "mcp__fs__write", tool_input: { command: "rm -rf /" } },
  ];
  for (const input of inputs) {
    const r = codex(input);
    assert.equal(r.stdout, "", JSON.stringify(input));
    assert.equal(r.stderr, "", JSON.stringify(input));
  }
});

test("ignores wrongly typed cwd and agent_type instead of crashing the guard", () => {
  const [check] = toClaude({ tool_name: "Bash", tool_input: { command: "ls" }, cwd: 42, agent_type: {} });
  assert.deepEqual(check.payload, { tool_name: "Bash", tool_input: { command: "ls" }, cwd: process.cwd() });
});

test("fails open when a guard fails, and says so in one line", () => {
  const logged = [];
  const out = handle(bashInput("/p", "ls"), { runner: () => { throw new Error("spawn ETIMEDOUT"); }, log: (m) => logged.push(m) });
  assert.equal(out, null);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /failing open.*ETIMEDOUT/);
});

test("keeps checking the remaining paths after one guard run fails", () => {
  const runner = (script, payload) => {
    if (payload.tool_input.file_path === "a.js") throw new Error("boom");
    return { hookSpecificOutput: { permissionDecision: "deny", permissionDecisionReason: "second path" } };
  };
  const p = patch("*** Add File: a.js", "+1", "*** Add File: b.js", "+2");
  assertDeny(handle(patchInput("/p", p), { runner, log: () => {} }), /second path/);
});

test("reports a guard script that cannot run as an error", () => {
  assert.throws(() => runGuard("does-not-exist-guard.mjs", {}), /guard exited with status 1/);
});

const heredoc = (p, { prefix = "", open = "<<'EOF'", close = "EOF" } = {}) => `${prefix}apply_patch ${open}\n${p}\n${close}\n`;

test("keeps guarding when the shell workdir is outside the project or in a nested repo", () => withProject((dir) => {
  write(dir, "vendor/lib/.git/HEAD", "ref: refs/heads/main\n");
  for (const cwd of [dirname(dir), parse(dir).root, join(dir, "vendor", "lib")]) {
    const at = (input) => codex(input, { session: dir }).out;
    assertDeny(at(bashInput(cwd, "rm -rf /")), /blocked/);
    assertDeny(at(bashInput(cwd, `cd ${basename(dir)} && git reset --hard`)), /git reset --hard/);
    assertDeny(at(bashInput(cwd, "echo x > src/a.js", { agent_type: "code-reviewer" })), /read-only/);
  }
  const parent = dirname(dir);
  const env = patch(`*** Add File: ${basename(dir)}/.env`, "+K=1");
  assertDeny(codex(bashInput(parent, heredoc(env)), { session: dir }).out, /\.env is protected/);
  assertDeny(codex(patchInput(parent, env), { session: dir }).out, /\.env is protected/);
}));

test("anchors on a session subdirectory, and falls back to the payload cwd outside any framework project", () => withProject((dir) => {
  write(dir, "src/keep.txt", "x");
  assertDeny(codex(bashInput(dirname(dir), "git reset --hard"), { session: join(dir, "src") }).out, /git reset --hard/);
  withProject((plain) => {
    assertDeny(codex(bashInput(dir, "git reset --hard"), { session: plain }).out, /git reset --hard/);
  }, { framework: false });
}));

test("guardEnv pins the session project and keeps an existing CLAUDE_PROJECT_DIR", () => withProject((dir) => {
  assert.equal(guardEnv({}, dir).CLAUDE_PROJECT_DIR, dir);
  assert.equal(guardEnv({ CLAUDE_PROJECT_DIR: "/set" }, dir).CLAUDE_PROJECT_DIR, "/set");
  withProject((plain) => assert.equal("CLAUDE_PROJECT_DIR" in guardEnv({}, plain), false), { framework: false });
}));

test("denies shell apply_patch in any form other than the one Codex intercepts", () => withProject((dir) => {
  const p = patch(...update("settings.json"));
  const commands = [
    'apply_patch "$(cat p.txt)"',
    "cat p.txt | apply_patch",
    "printf '*** %s\\n' 'Begin Patch' 'Add File: .claude/settings.json' '+{}' 'End Patch' | apply_patch",
    "applypatch < p.txt",
    heredoc(p, { prefix: "cd .claude; " }),
    heredoc(p, { prefix: "pushd .claude && " }),
    heredoc(p, { prefix: "cd . && cd .claude && " }),
    heredoc(p, { prefix: "cd $TARGET && " }),
    heredoc(p, { open: "<<EOF" }),
    `cat <<'A'\n*** Update File: decoy\nA\n${heredoc(patch("  *** Add File: .env", "+K=1"))}`,
    `${heredoc(patch(...update("src/a.js")))}cat p.txt | apply_patch\n`,
    'bash -lc "apply_patch < p.txt"',
    "bash <<'EOF'\napply_patch < p.txt\nEOF\n",
    "sleep 1 & apply_patch < p.txt",
    'echo "$(apply_patch < p.txt)"',
    "if true; then apply_patch < p.txt; fi",
    "Get-Content p.txt | & apply_patch.bat",
  ];
  for (const command of commands) {
    assertDeny(handle(bashInput(dir, command), { runner: () => ({}), sessionCwd: dir }), /use the apply_patch tool/);
  }
  assertDeny(codex(bashInput(dir, "cat p.txt | apply_patch")).out, /use the apply_patch tool/);
}));

test("allows the intercepted heredoc forms and mere mentions of apply_patch", () => withProject((dir) => {
  const p = patch(...update("a.js"));
  const commands = [
    heredoc(p),
    heredoc(p, { prefix: "cd src && ", open: '<<"PATCH"', close: "PATCH" }),
    heredoc(p, { prefix: "cd 'my dir' && ", open: "<<-'EOF'", close: "\tEOF" }),
    "grep -rn apply_patch src",
    "which apply_patch",
    'echo "run apply_patch later"',
    "git commit -m 'fix `apply_patch` parsing'",
    "ls # apply_patch",
  ];
  for (const command of commands) {
    assert.equal(handle(bashInput(dir, command), { runner: () => ({}), sessionCwd: dir }), null, command);
  }
}));

test("adds no denial of its own in a project without the framework", () => withProject((dir) => {
  const many = patch(...Array.from({ length: 201 }, (_, i) => `*** Delete File: f${i}`));
  for (const input of [bashInput(dir, "cat p.txt | apply_patch"), patchInput(dir, many), patchInput(dir, patch("*** Delete File: .env."))]) {
    assert.equal(handle(input, { runner: () => ({}), sessionCwd: dir, platform: "win32" }), null);
  }
}, { framework: false }));

test("a new Begin Patch marker ends the previous update hunk", () => {
  const text = `*** Update File: decoy\n${patch("  *** Add File: .env", "+K=1")}`;
  assert.deepEqual(patchPaths(text), ["decoy", ".env"]);
});

const ALIASES = [
  ".claude/settings.json.",
  ".claude./settings.json",
  ".claude /settings.json",
  ".claude/settings.json::$DATA",
  ".env::$DATA",
  "hooks/guard-bash.mjs.",
  "hooks/hooks.json.",
  "CLAUDE~2/settings.local.json",
  "GITHUB~1/workflows/x.yml",
  "PROJEC~1/risk-acceptances.md",
  "src\\SETTIN~1.JSO",
];

test("recognises Windows alias spellings but not ordinary paths", () => {
  for (const path of ALIASES) assert.equal(windowsAlias(path), true, path);
  for (const path of ["src/a.js", "./src/../a.js", "C:\\p\\.env", "D:/p/a.b.c", "../x", "docs/notes~draft.md", "a/backup~", ".github/workflows/x.yml"]) {
    assert.equal(windowsAlias(path), false, path);
  }
});

test("denies alias paths on Windows, including via the cd target or the workdir", () => withProject((dir) => {
  const opts = { runner: () => ({}), sessionCwd: dir, platform: "win32" };
  const deny = (input) => assertDeny(handle(input, opts), /Windows alias/);
  for (const path of ALIASES) deny(patchInput(dir, patch(...update(path))));
  deny(bashInput(dir, heredoc(patch(...update("settings.json")), { prefix: "cd '.claude.' && " })));
  deny(bashInput(join(dir, "CLAUDE~2"), heredoc(patch(...update("settings.json")))));
  assert.equal(handle(patchInput(dir, patch(...update(".env."))), { ...opts, platform: "linux" }), null);
}));

test("denies an alias spelling end to end on Windows", { skip: process.platform !== "win32" }, () => withProject((dir) => {
  assertDeny(codex(patchInput(dir, patch(...update(".claude/settings.json::$DATA")))).out, /Windows alias/);
}));

test("denies a patch with too many files instead of risking the hook timeout", () => withProject((dir) => {
  const files = (n) => patch(...Array.from({ length: n }, (_, i) => `*** Delete File: f${i}.js`));
  let runs = 0;
  const opts = { runner: () => { runs++; return {}; }, sessionCwd: dir };
  assertDeny(handle(patchInput(dir, files(201)), opts), /split the patch/);
  assert.equal(runs, 0);
  assert.equal(handle(patchInput(dir, files(200)), opts), null);
  assert.equal(runs, 200);
}));

test("denies an oversized shell command mentioning apply_patch instead of scanning it", () => withProject((dir) => {
  const opts = { runner: () => ({}), sessionCwd: dir };
  const long = "x".repeat(100_001);
  assertDeny(handle(bashInput(dir, `echo apply_patch ${long}`), opts), /use the apply_patch tool/);
  assert.equal(handle(bashInput(dir, `echo ${long}`), opts), null);
  assert.equal(handle(bashInput(dir, heredoc(patch("*** Add File: a.js", `+${long}`))), opts), null);
}));

test("checks the tab-stripped body of a <<- heredoc, where bash removes leading tabs", () => withProject((dir) => {
  // Bash strips leading TABs from a <<- body, so these lines reach apply_patch as real headers.
  const body = patch(...update("src/a.js"), "\t*** Add File: .env", "+K=1", "\t\t*** Update File: .claude/settings.json", "@@", "-a", "+b");
  for (const role of [{}, { agent_type: "backend-engineer" }]) {
    for (const prefix of ["", "cd src && "]) {
      const command = heredoc(body, { prefix, open: "<<-'EOF'", close: "\tEOF" });
      assertDeny(codex(bashInput(dir, command, role)).out, /(\.env|settings\.json) is protected/);
    }
  }
  const targets = toClaude(bashInput(dir, heredoc(body, { open: "<<-'EOF'" }))).map((c) => c.payload.tool_input.file_path).filter(Boolean);
  assert.deepEqual(targets.sort(), [".claude/settings.json", ".env", "src/a.js"]);
}));

test("denies shell forms that look intercepted but that Codex runs through the shell", () => withProject((dir) => {
  const p = patch(...update("src/a.js"));
  const commands = [
    heredoc(p, { prefix: 'cd "" && ' }),
    heredoc(p, { prefix: "cd '' && " }),
    heredoc(p, { prefix: "cd #x && " }),
    heredoc(p, { prefix: 'cd "a\\b" && ' }),
    heredoc(p, { prefix: "cd 'a\\b' && " }),
    ` \n${heredoc(p)}`,
    `\f\n${heredoc(p)}`,
    `\v\n${heredoc(p)}`,
    `\r\n${heredoc(p)}`,
    `${heredoc(p)} \n`,
    // A heredoc opener after a comment opens no heredoc, so the body runs as commands.
    "cat #x <<'EOF'\napply_patch < p.txt\nEOF\n",
    "cat <<'EOF'\napply_patch < p.txt\nEOF\n",
  ];
  for (const command of commands) {
    assertDeny(handle(bashInput(dir, command), { runner: () => ({}), sessionCwd: dir }), /use the apply_patch tool/, JSON.stringify(command));
  }
  // Leading blank lines of spaces and tabs only are still the intercepted form.
  assert.equal(handle(bashInput(dir, ` \t\n\n${heredoc(p)}`), { runner: () => ({}), sessionCwd: dir }), null);
}));

test("denies when a guard times out in a framework project, and fails open otherwise", () => {
  const timeout = () => { throw Object.assign(new Error("guard could not run: ETIMEDOUT"), { code: "ETIMEDOUT" }); };
  withProject((dir) => {
    const logged = [];
    assertDeny(handle(bashInput(dir, "ls"), { runner: timeout, sessionCwd: dir, log: (m) => logged.push(m) }), /took too long to check.*split/);
    assert.equal(logged.length, 0);
    assertDeny(handle(patchInput(dir, patch(...update("src/a.js"))), { runner: timeout, sessionCwd: dir }), /took too long/);
  });
  withProject((plain) => {
    const logged = [];
    assert.equal(handle(bashInput(plain, "ls"), { runner: timeout, sessionCwd: plain, log: (m) => logged.push(m) }), null);
    assert.match(logged[0], /failing open.*ETIMEDOUT/);
  }, { framework: false });
});

test("runGuard marks a guard timeout with code ETIMEDOUT", () => {
  // A guard that never answers; the spawn timeout must kill it.
  assert.throws(() => runGuard("guard-bash.mjs", {}, process.cwd(), { timeout: 1 }), (e) => e.code === "ETIMEDOUT");
});

test("always gives Codex a non-empty reason, with a sentence break before the ask note", () => {
  const out = (permissionDecision, permissionDecisionReason) => fromClaude({ hookSpecificOutput: { permissionDecision, permissionDecisionReason } }).hookSpecificOutput.permissionDecisionReason;
  assert.match(out("ask", "must approve this edit"), /must approve this edit\. Codex hooks cannot ask/);
  assert.match(out("ask", "needs approval."), /needs approval\. Codex hooks/);
  for (const decision of ["deny", "ask"]) {
    for (const reason of [undefined, "", "   "]) {
      assert.match(out(decision, reason), /^project-kickstarter guard: blocked/);
      assert.doesNotMatch(out(decision, reason), /undefined/);
    }
  }
});
