#!/usr/bin/env node
// Codex hook adapter (PreToolUse). Translates Codex hook payloads into the
// Claude-style payloads the framework guards understand, runs the unchanged
// guard scripts, and translates their answer back.
//   node hooks/adapters/codex.mjs
// Bash         -> guard-bash.mjs (plus guard-paths.mjs for a patch run via the shell)
// apply_patch  -> guard-paths.mjs, once per file named in the patch
// Contract: https://developers.openai.com/codex/hooks
// Codex parses permissionDecision "ask" but does not support it (the call
// would continue), so ask becomes deny. Allow is exit 0 with no output.
// Malformed input and guard crashes fail open, like the Claude hooks. A guard
// timeout denies where the framework is enabled, since the guard was still judging.
// The adapter denies on its own (only where the framework is enabled) what the
// guards cannot judge: unreadable shell patches, Windows path aliases and
// patches too large to check before the hook times out.
import { spawnSync } from "node:child_process";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readInput } from "../lib/common.mjs";
import { heredocs, normalizeSegment, segments, stripHeredocs } from "../lib/bash-rules.mjs";
import { findProjectRoot, isFrameworkEnabled } from "../../scripts/lib/project.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

// A timed-out hook lets the tool run, and each path costs one guard process.
const MAX_PATCH_PATHS = 200;

// File headers of the apply_patch format, as read by openai/codex
// codex-rs/apply-patch/src/streaming_parser.rs (tag rust-v0.172.0).
const HEADER = /^\*\*\* (Add File|Delete File|Update File|Move to): ([\s\S]+)$/;
const SPACE = /\p{White_Space}/u;

// Codex trims header lines by Unicode White_Space. Done with indexes because
// an end-anchored regex is quadratic on long runs of spaces, and a hook that
// times out lets the tool run.
function trimLine(line, { keepStart }) {
  let start = 0;
  let end = line.length;
  while (end > start && SPACE.test(line[end - 1])) end--;
  if (!keepStart) while (start < end && SPACE.test(line[start])) start++;
  return line.slice(start, end);
}

/** Every path an apply_patch text adds, deletes, updates or moves to. */
export function patchPaths(text) {
  const paths = [];
  let inUpdate = false;
  for (const line of String(text).split("\n")) {
    if (!line.includes("*** ")) continue;
    // Inside an update hunk a leading space marks a context line, not a header.
    const trimmed = trimLine(line, { keepStart: inUpdate });
    if (trimmed === "*** Begin Patch") { inUpdate = false; continue; }
    const m = HEADER.exec(trimmed);
    if (!m) continue;
    if (m[1] !== "Move to") inUpdate = m[1] === "Update File";
    paths.push(m[2]);
  }
  return [...new Set(paths)];
}

/**
 * Paths a patch text names, read both as written and with leading TABs removed
 * from every line. Bash strips them from a `<<-` heredoc body, and a TAB-led
 * line is context to one reader but a header to the other; checking the union
 * means neither reading can hide a file.
 */
function patchPathsAnyReading(text) {
  return [...new Set([...patchPaths(text), ...patchPaths(String(text).replace(/^\t+/gm, ""))])];
}

// The one shell form Codex intercepts and applies itself
// (codex-rs/apply-patch/src/invocation.rs): `[cd DIR &&] apply_patch <<'EOF'`.
// DIR must be a non-empty literal and the delimiter quoted, so nothing is
// expanded. Forms Codex's tree-sitter query may reject are not accepted here:
// an empty quoted DIR, a backslash in DIR, or a bare DIR starting a comment.
const INTERCEPTED_OPENER = /^[ \t]*(?:cd[ \t]+(?:"([^"$`\\]+)"|'([^'\\]+)'|([^\s&;|"'$`~*?[\]{}()<>\\#-][^\s&;|"'$`~*?[\]{}()<>\\]*))[ \t]*&&[ \t]*)?(?:apply_patch|applypatch)[ \t]*<<(-?)[ \t]*(?:'(\w+)'|"(\w+)")[ \t]*$/;
// Only lines bash and tree-sitter both treat as blank. JS trim() also skips
// NBSP, form feed, VT and CR, which bash runs as a command word.
const BLANK = /^[ \t]*$/;

/** { dir } when the whole command is the intercepted form, otherwise null. */
function interceptedPatch(command) {
  const lines = command.split("\n");
  const first = lines.findIndex((l) => !BLANK.test(l));
  const m = INTERCEPTED_OPENER.exec(lines[first] ?? "");
  if (!m) return null;
  const [, doubleQuoted, singleQuoted, bare, dash, d1, d2] = m;
  const end = lines.findIndex((l, i) => i > first && (dash ? l.replace(/^\t+/, "") : l) === (d1 ?? d2));
  // Anything after the terminator is a further command.
  if (end === -1 || lines.slice(end + 1).some((l) => !BLANK.test(l))) return null;
  return { dir: doubleQuoted ?? singleQuoted ?? bare ?? null };
}

// The command scan is superlinear on hostile text; longer commands count as unreadable.
const MAX_SCANNED_CHARS = 100_000;
const PATCH_PROGRAM = /^(?:apply_patch|applypatch)(?:\.(?:bat|cmd|exe))?$/i;
// `sh -c "<body>"`-style wrappers; group 2 is the body.
const WRAPPER = /^(?:(?:ba|z|da|k)?sh\s+(?:-[a-zA-Z]+\s+)*-[a-zA-Z]*c|(?:pwsh|powershell)(?:\.exe)?\s+(?:-\w+\s+)*-(?:c|command)|cmd(?:\.exe)?\s+\/c|eval)\s+(["'])([\s\S]*)\1\s*$/i;

/** Whether apply_patch is a command word (not merely mentioned) in a shell command. Best effort. */
function runsApplyPatch(command, depth = 0) {
  if (depth > 3 || !/apply_?patch/i.test(command)) return false;
  if (command.length > MAX_SCANNED_CHARS) return true;
  // Every heredoc body is scanned as commands, not only those fed to a shell:
  // an opener after a `#` or inside an open quote opens no heredoc, so its
  // "body" runs. A false deny here only costs a rewrite of the command.
  if (heredocs(command).some((h) => runsApplyPatch(h.body, depth + 1))) return true;
  for (const raw of segments(stripHeredocs(command))) {
    // $(...), backticks and a single "&" also start commands; single-quoted text does not.
    const live = raw.replace(/("(?:[^"\\]|\\.)*")|'[^']*'/g, (m, doubleQuoted) => doubleQuoted ?? "''");
    for (const part of [raw, ...live.split(/\$\(|`|(?<![<>])&/).slice(1)]) {
      const seg = normalizeSegment(part.replace(/^[\s&]+/, ""));
      const wrapped = WRAPPER.exec(seg);
      if (wrapped && runsApplyPatch(wrapped[2], depth + 1)) return true;
      const program = seg.split(/[\s<>]/)[0].replace(/["']/g, "").split(/[\\/]/).pop();
      if (PATCH_PROGRAM.test(program)) return true;
    }
  }
  return false;
}

/** Command and working directory of a payload, or null when there is nothing to check. */
function readCall(input) {
  const command = input?.tool_input?.command;
  if (typeof command !== "string" || !command) return null;
  const cwd = typeof input.cwd === "string" && input.cwd ? input.cwd : process.cwd();
  return { command, cwd };
}

/** Files a call patches: { dir: shell `cd` target, targets: [{ header, file }] }. */
function patchTargets(toolName, command, cwd) {
  let dir = null;
  if (toolName === "Bash") {
    // Any patch text next to a mention of apply_patch is checked, whatever the form.
    if (!/\b(apply_patch|applypatch)\b/.test(command) || !command.includes("*** Begin Patch")) return { dir, targets: [] };
    dir = interceptedPatch(command)?.dir ?? null;
  } else if (toolName !== "apply_patch") {
    return { dir, targets: [] };
  }
  const targets = patchPathsAnyReading(command).map((header) => ({ header, file: dir ? resolve(cwd, dir, header) : header }));
  return { dir, targets };
}

/** Codex payload -> list of { guard, payload } to run (empty = nothing to check). */
export function toClaude(input) {
  const call = readCall(input);
  if (!call) return [];
  const { command, cwd } = call;
  const agent = typeof input.agent_type === "string" && input.agent_type ? { agent_type: input.agent_type } : {};
  const check = (guard, tool_name, tool_input) => ({ guard, payload: { tool_name, tool_input, cwd, ...agent } });
  const edits = patchTargets(input.tool_name, command, cwd).targets.map((t) => check("guard-paths.mjs", "Write", { file_path: t.file }));
  return input.tool_name === "Bash" ? [check("guard-bash.mjs", "Bash", { command }), ...edits] : edits;
}

/**
 * Environment for the guards, with the project root pinned to the session.
 * Codex puts a shell call's own workdir in the payload cwd, which must only
 * resolve relative paths: a workdir outside the project would otherwise switch
 * the guards off. The hook process itself runs in the session cwd.
 */
export function guardEnv(env = process.env, sessionCwd = process.cwd()) {
  if (env.CLAUDE_PROJECT_DIR) return env;
  const root = findProjectRoot(sessionCwd);
  return isFrameworkEnabled(root) ? { ...env, CLAUDE_PROJECT_DIR: root } : env;
}

// NTFS/Win32 spellings that name another file than their text suggests:
// trailing dot or space, "name::$DATA" streams and 8.3 short names (CLAUDE~2).
const SHORT_NAME = /^[^.]{0,6}~\d{1,6}(\.[^.]{0,3})?$/;

/** Whether any segment of a path is a Windows alias spelling. */
export function windowsAlias(path) {
  return String(path).replace(/^[A-Za-z]:/, "").split(/[\\/]/).some((s) => s !== "." && s !== ".."
    && (s.endsWith(".") || s.endsWith(" ") || s.includes(":") || SHORT_NAME.test(s)));
}

/** The root the guards will use, when it has the framework; otherwise null. */
function enforcedRoot(input, sessionCwd) {
  const call = readCall(input);
  if (!call) return null;
  const root = findProjectRoot(guardEnv(process.env, sessionCwd).CLAUDE_PROJECT_DIR || call.cwd);
  return isFrameworkEnabled(root) ? root : null;
}

/** Why the adapter itself blocks a call, or null. */
function adapterDenial(input, { platform, sessionCwd }) {
  // Without the framework there is nothing to enforce.
  const root = enforcedRoot(input, sessionCwd);
  if (!root) return null;
  const { command, cwd } = readCall(input);

  if (input.tool_name === "Bash" && !interceptedPatch(command) && runsApplyPatch(command)) {
    return "the files this shell command would patch cannot be checked; use the apply_patch tool instead.";
  }
  const { dir, targets } = patchTargets(input.tool_name, command, cwd);
  if (targets.length > MAX_PATCH_PATHS) {
    return `the patch names ${targets.length} files, more than the ${MAX_PATCH_PATHS} that can be checked; split the patch.`;
  }
  if (platform === "win32") {
    // The relative form covers aliases that arrive through the workdir or `cd`.
    const alias = targets.find((t) => windowsAlias(t.header) || windowsAlias(relative(root, resolve(cwd, t.file))));
    if (alias || (dir && targets.length && windowsAlias(dir))) {
      return `${alias?.header ?? dir} uses a Windows alias spelling (trailing dot or space, ":" stream or ~N short name) that path rules cannot check; use the full, plain path.`;
    }
  }
  return null;
}

const deny = (reason) => ({
  hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason },
});

/** Claude-style guard output -> Codex hook output (null = allow, print nothing). */
export function fromClaude(out) {
  const { permissionDecision: decision, permissionDecisionReason: reason } = out?.hookSpecificOutput ?? {};
  if (decision !== "deny" && decision !== "ask") return null;
  // Codex ignores a deny whose reason is blank.
  const text = (typeof reason === "string" && reason.trim()) || "project-kickstarter guard: blocked";
  if (decision === "deny") return deny(text);
  return deny(`${text.endsWith(".") ? text : `${text}.`} Codex hooks cannot ask for approval, so this is blocked; ask the user to run or make this change themselves.`);
}

/**
 * Run one guard script on a payload. Throws when it produced no answer because
 * it failed; a timeout throws an error with code ETIMEDOUT.
 */
export function runGuard(guard, payload, sessionCwd = process.cwd(), { timeout = 20000 } = {}) {
  const res = spawnSync(process.execPath, [join(HERE, "..", guard)], { input: JSON.stringify(payload), encoding: "utf8", env: guardEnv(process.env, sessionCwd), timeout });
  // Pass on the guards' own warnings, but never a raw crash trace.
  for (const line of (res.stderr ?? "").split("\n")) {
    if (line.startsWith("project-kickstarter ")) process.stderr.write(`${line}\n`);
  }
  const answer = (res.stdout ?? "").split("\n").find((l) => l.trim().startsWith("{"));
  if (answer) return JSON.parse(answer);
  if (res.error) throw Object.assign(new Error(`guard could not run: ${res.error.code ?? res.error.name}`), { code: res.error.code });
  if (res.status !== 0) throw new Error(`guard exited with status ${res.status}`);
  return {};
}

function safely(fn) {
  try { return fn(); } catch { return null; }
}

function warn(message) {
  process.stderr.write(`${message}\n`);
}

/** Check a Codex payload; the adapter's own denial, else the first guard deny or ask, wins. */
export function handle(input, { runner = runGuard, log = warn, platform = process.platform, sessionCwd = process.cwd() } = {}) {
  try {
    const reason = adapterDenial(input, { platform, sessionCwd });
    if (reason) return deny(`project-kickstarter guard: ${reason}`);
  } catch (e) {
    // The guards below must still run.
    log(`project-kickstarter codex adapter: own checks failed, failing open (${e.message})`);
  }
  for (const { guard, payload } of toClaude(input)) {
    try {
      const answer = fromClaude(runner(guard, payload, sessionCwd));
      if (answer) return answer;
    } catch (e) {
      // A guard that runs out of time was still judging, typically a very long
      // command; Claude Code would give it longer, so do not let it through.
      if (e?.code === "ETIMEDOUT" && safely(() => enforcedRoot(input, sessionCwd))) {
        return deny(`project-kickstarter guard: this call took too long to check (${guard} timed out); split it into smaller commands or patches.`);
      }
      // One failed check must not skip the remaining ones.
      log(`project-kickstarter codex adapter: ${guard} failed, failing open (${e.message})`);
    }
  }
  return null;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const answer = handle(await readInput());
    if (answer) process.stdout.write(`${JSON.stringify(answer)}\n`);
  } catch (e) {
    warn(`project-kickstarter codex adapter: internal error, failing open (${e.message})`);
  }
  process.exitCode = 0;
}
