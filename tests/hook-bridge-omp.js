/**
 * Tests for the omp hook bridge, private_dot_omp/private_agent/extensions/hook-bridge.ts.tmpl.
 *
 *   bun run tests/hook-bridge-omp.js
 *
 * The template is rendered with `chezmoi execute-template`, its hook directory is pointed at a temporary copy of the hooks, and its handlers are called with omp-shaped events. The hooks' own cases live in tests/hooks.py and tests/writing-style.sh; these check the omp mapping. Skipped on Windows, where the extension is not installed.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform === "win32") {
  console.log("SKIP omp hook bridge: the extension is not installed on Windows");
  process.exit(0);
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hook-bridge-omp-")));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));
const hookDir = path.join(tmp, "hooks");
fs.cpSync(path.join(root, ".chezmoitemplates", "agents"), hookDir, { recursive: true });
for (const name of fs.readdirSync(path.join(root, "dot_claude", "hooks"))) {
  const file = path.join(root, "dot_claude", "hooks", name);
  if (fs.statSync(file).isFile() && !name.endsWith(".tmpl")) fs.copyFileSync(file, path.join(hookDir, name.replace(/^executable_/, "")));
}

const render = Bun.spawnSync(
  ["chezmoi", "--source", root, "execute-template", "-f", "private_dot_omp/private_agent/extensions/hook-bridge.ts.tmpl"],
  { cwd: root },
);
if (render.exitCode !== 0) {
  console.error(`render failed: ${render.stderr}`);
  process.exit(1);
}
const homeDirs = /\[[^\]]*\]\.map\(\(dir\) => path\.join\(homedir\(\), dir\)\)/;
const source = render.stdout.toString();
assert.ok(homeDirs.test(source), "HOOK_DIRS definition not found in the rendered extension");

const uvProject = path.join(tmp, "uvproj");
fs.mkdirSync(uvProject);
fs.writeFileSync(path.join(uvProject, "uv.lock"), "");
fs.writeFileSync(path.join(uvProject, "pyproject.toml"), "");

/** Loads a rendered extension against a fake ExtensionAPI and returns its handlers and the messages it sent. */
async function load(file) {
  const handlers = {};
  const sent = [];
  const pi = {
    on: (name, handler) => (handlers[name] = handler),
    sendMessage: (message, options) => sent.push({ message, options }),
  };
  (await import(file)).default(pi);
  return { handlers, sent };
}
const notified = [];
function context(cwd, { confirm, hasUI = true } = {}) {
  return {
    cwd,
    hasUI,
    ui: { confirm: async () => confirm, notify: (message, type) => notified.push({ message, type }) },
    sessionManager: { getSessionId: () => `omp-${crypto.randomUUID()}` },
  };
}

const pluginFile = path.join(tmp, "hook-bridge.ts");
fs.writeFileSync(pluginFile, source.replace(homeDirs, JSON.stringify([hookDir])));
const { handlers } = await load(pluginFile);
for (const name of ["tool_call", "tool_result", "session_stop", "session_shutdown"]) assert.ok(handlers[name], name);

const prose = "判断は安全側に" + "倒す。";
// [expected, omp tool, input, reason substring when blocked]
const cases = [
  ["pass", "bash", { command: "git status" }],
  ["block", "bash", { command: "pip install requests" }, "Package Manager Mismatch"],
  ["block", "bash", { command: `gh pr create --title t --body "${prose}"` }, "倒す"],
  ["block", "write", { path: "a.md", content: prose }, "倒す"],
  ["pass", "write", { path: "a.ts", content: prose }],
  ["block", "edit", { path: "a.md", old_string: "x", new_string: prose }, "倒す"],
  ["block", "edit", { input: `@@:open a.md\n@@:find\nold\n@@:rep\n${prose}` }, "倒す"],
  ["pass", "edit", { input: `@@:open a.md\n@@:find\n${prose}\n@@:rep\n新しい文` }],
  ["block", "edit", { input: `[a.md#1A2B]\nPUT 1.=1:\n+${prose}` }, "倒す"],
  ["block", "edit", { path: "a.md", edits: [{ op: "update", diff: `@@\n-old\n+${prose}` }] }, "倒す"],
  ["block", "apply_patch", { input: `*** Begin Patch\n*** Add File: a.md\n+${prose}\n*** End Patch` }, "倒す"],
  ["pass", "read", { path: "a.md" }],
];
let failures = 0;
for (const [expected, toolName, input, reason] of cases) {
  const result = await handlers.tool_call({ type: "tool_call", toolName, toolCallId: "c", input }, context(uvProject));
  const actual = result?.block ? "block" : "pass";
  const ok = actual === expected && (actual === "pass" || result.reason.includes(reason));
  if (!ok) failures++;
  console.log(`${ok ? "OK  " : "FAIL"} ${toolName} ${JSON.stringify(input)} -> ${actual}${ok ? "" : `: ${result?.reason}`}`);
}
console.log(`${cases.length - failures}/${cases.length} guard cases passed`);

// Deterministic hooks check the exact payloads and how each answer is applied.
fs.writeFileSync(path.join(hookDir, "fixture.js"), `
const input = await Bun.stdin.json();
const event = input.hook_event_name;
if (event === "PostToolUse") {
  if (process.argv[2] === "async") { console.error("woken: " + input.tool_input.command); process.exit(2); }
  console.log(JSON.stringify({ systemMessage: "shown", hookSpecificOutput: { additionalContext: JSON.stringify(input) } }));
  process.exit(0);
}
if (event === "Stop") {
  if (input.stop_hook_active) process.exit(0);
  const prompt = require("node:fs").readFileSync(input.transcript_path, "utf8").split("\\n")[0];
  console.log(JSON.stringify({ decision: "block", reason: JSON.stringify({ reply: input.last_assistant_message, prompt: JSON.parse(prompt).message.content }) }));
  process.exit(0);
}
console.log(JSON.stringify({ hookSpecificOutput: {
  permissionDecision: input.tool_input.command === "ask" ? "ask" : "deny",
  permissionDecisionReason: JSON.stringify(input),
} }));
`);
const fixtureHooks = [
  { name: "pre", file: "fixture.js", runner: "bun", args: [], event: "PreToolUse", tools: ["Bash", "Write", "Edit", "apply_patch", "mcp"], async: false, timeout: 0 },
  { name: "post", file: "fixture.js", runner: "bun", args: [], event: "PostToolUse", tools: ["Bash"], async: false, timeout: 0 },
  { name: "post-async", file: "fixture.js", runner: "bun", args: ["async"], event: "PostToolUse", tools: ["Bash"], async: true, timeout: 10 },
  { name: "stop", file: "fixture.js", runner: "bun", args: [], event: "Stop", tools: [], async: false, timeout: 0 },
];
const fixtureFile = path.join(tmp, "fixture-bridge.ts");
fs.writeFileSync(fixtureFile, source
  .replace(homeDirs, JSON.stringify([hookDir]))
  .replace(/^const HOOKS: Hook\[\] = .*$/m, `const HOOKS: Hook[] = ${JSON.stringify(fixtureHooks)}`));
const fixture = await load(fixtureFile);
const ctx = { ...context(uvProject), sessionManager: { getSessionId: () => "omp-session" } };

for (const [toolName, input, claudeName, claudeInput] of [
  ["bash", { command: "git status", timeout: 5 }, "Bash", { command: "git status" }],
  ["write", { path: "a.md", content: "text" }, "Write", { file_path: "a.md", content: "text" }],
  ["edit", { path: "a.md", old_string: "old", new_string: "new" }, "Edit", { file_path: "a.md", old_string: "old", new_string: "new" }],
  ["edit", { input: "@@:open \"a.md\"\n@@:find\nold\n@@:after\nnew\n\\@@:open x" }, "apply_patch", { command: "*** Update File: a.md\n+new\n+@@:open x" }],
  ["apply_patch", { input: "patch document" }, "apply_patch", { command: "patch document" }],
  ["mcp__atlassian__createJiraIssue", { summary: "s" }, "mcp__atlassian__createJiraIssue", { summary: "s" }],
]) {
  const result = await fixture.handlers.tool_call({ toolName, toolCallId: "c", input }, ctx);
  assert.equal(result.block, true);
  assert.deepEqual(JSON.parse(result.reason), {
    hook_event_name: "PreToolUse",
    session_id: "omp-session",
    cwd: uvProject,
    tool_name: claudeName,
    tool_input: claudeInput,
  });
}
console.log("OK   payload mapping for bash, write, edit modes, apply_patch and MCP");

const ask = { toolName: "bash", toolCallId: "c", input: { command: "ask" } };
assert.equal(await fixture.handlers.tool_call(ask, context(uvProject, { confirm: true })), undefined);
assert.equal((await fixture.handlers.tool_call(ask, context(uvProject, { confirm: false }))).block, true);
assert.equal((await fixture.handlers.tool_call(ask, context(uvProject, { hasUI: false }))).block, true);
console.log("OK   ask opens a confirm dialog and blocks when declined or without a UI");

const posted = await fixture.handlers.tool_result(
  { toolName: "bash", toolCallId: "c", input: { command: "git push" }, content: [{ type: "text", text: "pushed" }], details: undefined, isError: false },
  ctx,
);
const payload = JSON.parse(posted.additionalContext);
assert.deepEqual(payload.tool_input, { command: "git push", run_in_background: false });
assert.deepEqual(payload.tool_response, { stdout: "pushed", stderr: "" });
assert.deepEqual(notified, [{ message: "shown", type: "info" }]);
for (let i = 0; i < 100 && fixture.sent.length === 0; i++) await Bun.sleep(50);
assert.deepEqual(fixture.sent, [
  { message: { customType: "hook-bridge", content: "woken: git push", display: true }, options: { triggerTurn: true, deliverAs: "aside" } },
]);
const background = await fixture.handlers.tool_result(
  { toolName: "bash", toolCallId: "c", input: { command: "sleep 1" }, content: [], details: { async: { state: "running" } }, isError: false },
  ctx,
);
assert.equal(JSON.parse(background.additionalContext).tool_input.run_in_background, true);
assert.equal(
  await fixture.handlers.tool_result({ toolName: "bash", toolCallId: "c", input: { command: "x" }, content: [], isError: true }, ctx),
  undefined,
);
fixture.handlers.session_shutdown();
console.log("OK   PostToolUse context, systemMessage notice, async wake, background flag, errors skipped");

const stop = {
  type: "session_stop",
  messages: [
    { role: "user", content: [{ type: "text", text: "the prompt" }] },
    { role: "assistant", content: [{ type: "text", text: "the reply" }] },
  ],
  last_assistant_message: { role: "assistant", content: [{ type: "text", text: "the reply" }] },
  session_id: "omp-session",
  stop_hook_active: false,
};
const blocked = await fixture.handlers.session_stop(stop, ctx);
assert.equal(blocked.decision, "block");
assert.deepEqual(JSON.parse(blocked.reason), { reply: "the reply", prompt: "the prompt" });
assert.equal(await fixture.handlers.session_stop({ ...stop, stop_hook_active: true }, ctx), undefined);
console.log("OK   Stop block with the reply and prompt, passes when stop_hook_active");

process.exit(failures ? 1 : 0);
