/**
 * Tests for the omp hook bridge, private_dot_omp/private_agent/extensions/hook-bridge.ts.tmpl.
 *
 *   bun run tests/hook-bridge-omp.js
 *
 * The template is rendered with `chezmoi execute-template`, its hook directory is pointed at a temporary copy of the hooks, and its handlers are called with omp-shaped events. The hooks' own cases live in tests/hooks.py and tests/writing-style.sh; these check the omp mapping.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hook-bridge-omp-")));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));
const hookDir = path.join(tmp, "hooks");
fs.cpSync(path.join(root, ".chezmoitemplates", "agents"), hookDir, { recursive: true });
for (const name of fs.readdirSync(path.join(root, "dot_claude", "hooks"))) {
  const file = path.join(root, "dot_claude", "hooks", name);
  if (fs.statSync(file).isFile() && !name.endsWith(".tmpl")) fs.copyFileSync(file, path.join(hookDir, name.replace(/^executable_/, "")));
}

const template = Bun.spawnSync(
  ["chezmoi", "--source", root, "execute-template", "-f", "private_dot_omp/private_agent/extensions/hook-bridge.ts.tmpl"],
  { cwd: root },
);
if (template.exitCode !== 0) {
  console.error(`render failed: ${template.stderr}`);
  process.exit(1);
}
const homeDirs = /\[[^\]]*\]\.map\(\(dir\) => path\.join\(homedir\(\), dir\)\)/;
const source = template.stdout.toString();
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
    registerLinkScheme: (scheme) => (handlers.scheme = scheme),
    registerAssistantTextRenderer: (render) => (handlers.render = render),
    sendMessage: (message, options) => sent.push({ message, options }),
  };
  (await import(file)).default(pi);
  return { handlers, sent };
}
function context(cwd, { confirm, hasUI = true } = {}) {
  const notified = [];
  return {
    notified,
    cwd,
    hasUI,
    ui: { confirm: async () => confirm, notify: (message, type) => notified.push({ message, type }) },
    sessionManager: { getSessionId: () => `omp-${crypto.randomUUID()}` },
  };
}

const pluginFile = path.join(tmp, "hook-bridge.ts");
fs.writeFileSync(pluginFile, source.replace(homeDirs, JSON.stringify([hookDir])) + "\nexport { LAUNCHERS };\n");
const { LAUNCHERS } = await import(pluginFile);
const { handlers } = await load(pluginFile);
for (const name of ["tool_call", "tool_result", "session_stop", "session_shutdown"]) assert.ok(handlers[name], name);

const github = (command, options) =>
  handlers.tool_call({ toolName: "bash", input: { command } }, context(uvProject, options));
const create = "gh issue create --title test --body-file - <<'EOF'\nBody\nEOF";
assert.match((await github(create, { confirm: false })).reason, /declined[\s\S]*gh issue create/);
assert.equal(await github(create, { confirm: true }), undefined);
assert.equal((await github(create, { hasUI: false })).block, true);
assert.equal(await github("gh issue list", { hasUI: false }), undefined);
console.log("OK   GitHub issue creation requires confirmation; listing issues does not");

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

// No HEAD: the async watcher exits before querying GitHub.
const repo = path.join(tmp, "repo");
assert.equal(Bun.spawnSync(["git", "init", "-q", "-b", "main", repo]).exitCode, 0);
assert.equal(Bun.spawnSync(["git", "-C", repo, "remote", "add", "origin", "git@office:org/repo.git"]).exitCode, 0);
const pushOutput = "To https://github.com/org/repo.git\n   abc1234..def5678  main -> main";
for (const [language, code, text, isError, expected] of [
  ["py", `print(sh('git push'))`, pushOutput, false, true],
  ["js", `await sh("git push origin main")`, "", false, false],
  ["js", `await sh("git push upstream main")`, "", false, false],
  ["js", "await sh`git push`", pushOutput, false, true],
  ["js", "print(await sh(`git -C . push origin ${sha}:main`))", pushOutput, false, true],
  ["js", "print(await sh(`cd .; git push --force-with-lease origin main`))", "To https://github.com/org/repo.git\n + abc1234...def5678 main -> main (forced update)", false, true],
  ["js", "await sh(`git -C ${repo} push --dry-run origin main`)", pushOutput, false, false],
  ["js", `if (false) await sh("git push")`, "", false, false],
  ["js", `// await sh("git push")`, "", false, false],
  ["py", `# sh("git push")`, "", false, false],
  ["py", "print(sh(command))", pushOutput, false, true],
  ["py", `print("git push")`, "", false, false],
  ["py", `sh("git push --dry-run")`, pushOutput, false, false],
  ["js", `await sh("git push")`, "Everything up-to-date", false, false],
  ["py", `sh("git push")`, "rejected", true, false],
]) {
  const result = await handlers.tool_result(
    { toolName: "eval", input: { language, code }, content: [{ type: "text", text }], isError },
    context(repo),
  );
  assert.equal(Boolean(result?.additionalContext?.includes("watching CI")), expected, code);
}
handlers.session_shutdown();
console.log("OK   eval push notices and skipped pushes");

const git = (...args) => {
  const result = Bun.spawnSync(["git", "-C", repo, ...args]);
  assert.equal(result.exitCode, 0, result.stderr.toString());
};
git("remote", "add", "upstream", "ssh://git@github.com-misleading:22/other/private.git");
git("-c", "user.name=test", "-c", "user.email=test@example.org", "commit", "--no-gpg-sign", "--allow-empty", "-qm", "test");
const sshOutput = "To office:org/repo.git\n   abc1234..def5678  main -> main";
fs.writeFileSync(path.join(tmp, "ssh"), `#!/bin/bash
case "\${!#}" in
  git@office) user=work ;;
  git@github.com-misleading) user=other ;;
  *) echo "hostname example.org"; exit 0 ;;
esac
if [[ "$1" == -G ]]; then echo "hostname github.com"; exit 0; fi
[[ " $* " == *" -i /keys/project -o IdentitiesOnly=yes "* ]] && user=project
[[ "$1" == -T && -z "$FAIL_SSH" ]] && echo "Hi $user! You've successfully authenticated, but GitHub does not provide shell access." >&2
exit 1
`, { mode: 0o755 });
fs.writeFileSync(path.join(tmp, "gh"), `#!/bin/bash
echo "\${GH_TOKEN:-\${GITHUB_TOKEN:-active}} $*" >> "$GH_LOG"
case "$1 $2" in
  "auth token") [[ -z "$FAIL_AUTH" ]] || exit 1; echo "token-\${!#}" ;;
  "api user") echo me ;;
  "event listen")
    [[ "$REVIEW_MODE" != fallback ]] || exit 1
    [[ "$REVIEW_MODE" != event ]] || echo com.github.pull_request.review.submitted.v1
    exec sleep 20 ;;
  "api repos/org/repo/pulls/123") echo "open abc" ;;
  "api --paginate")
    if [[ "$3" == */pulls/123/comments* ]]; then
      echo '[{"user":{"login":"alice"},"created_at":"2099-01-01T00:00:00Z","body":"inline reply"}]'
    else
      echo '[]'
    fi ;;
  *check-runs*) echo '{"check_runs":[{"name":"build","status":"completed","conclusion":"success"}]}' ;;
  *status*) echo '{"statuses":[]}' ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
const log = path.join(tmp, "gh.log");
function watch(command, stdout = "", extra = {}, expectedExit = command.startsWith("git") ? 2 : 0) {
  fs.writeFileSync(log, "");
  const input = { cwd: repo, tool_name: "Bash", tool_input: { command }, tool_response: { stdout } };
  // Git Bash prepends its own tools to PATH at startup.
  const result = Bun.spawnSync([...LAUNCHERS.bash, "-c", `
    PATH="$PWD:$PATH"
    [[ $(command -v ssh) == "$PWD/ssh" && $(command -v gh) == "$PWD/gh" ]] || exit 1
    source hooks/watch-github.sh
  `], {
    cwd: tmp,
    stdin: Buffer.from(JSON.stringify(input)),
    env: {
      ...process.env, TMPDIR: tmp, GH_TOKEN: "", GITHUB_TOKEN: "",
      WATCH_GITHUB_CI_INTERVAL: "0", WATCH_GITHUB_REVIEW_TIMEOUT: "0", GH_LOG: log, ...extra,
    },
    timeout: 15_000,
  });
  assert.equal(result.exitCode, expectedExit, result.stderr.toString());
  return fs.readFileSync(log, "utf8") + result.stderr.toString();
}
assert.match(watch("git push upstream main"), /token-other api repos\/other\/private\/commits/);
git("config", "remote.pushDefault", "upstream");
assert.match(watch("git push"), /token-other api repos\/other\/private\/commits/);
assert.match(watch("git push origin main"), /token-work api repos\/org\/repo\/commits/);
assert.match(watch("git push", sshOutput), /token-work api repos\/org\/repo\/commits/);
git("config", "branch.main.pushRemote", "origin");
assert.match(watch("git push"), /token-work api repos\/org\/repo\/commits/);
for (const key of ["GH_TOKEN", "GITHUB_TOKEN"]) {
  assert.match(watch("git push", sshOutput, { [key]: "provided", FAIL_AUTH: "1", FAIL_SSH: "1" }), /provided api repos\/org\/repo/);
}
assert.match(watch("git push", sshOutput, { FAIL_SSH: "1" }), /Cannot identify the GitHub account/);
assert.equal(watch("git push", "To elsewhere:org/repo.git", {}, 0), "");
assert.match(watch("git push", "To https://github.com/org/repo.git"), /active api repos\/org\/repo/);
assert.match(watch("git push", sshOutput, { FAIL_AUTH: "1" }), /Cannot read GitHub credentials for work/);
assert.match(watch("gh pr comment 123 -R org/repo -b ok"), /token-work api user/);
assert.match(watch("gh pr comment 123 -R other/private -b ok"), /active api user/);
assert.match(watch("gh pr comment https://github.com/other/private/pull/123 -b ok"), /active api user/);
assert.match(watch("gh api repos/other/private/issues/123/comments -f body=ok"), /active api user/);
git("config", "core.sshCommand", "ssh -i /keys/project -o IdentitiesOnly=yes");
assert.match(watch("git push", sshOutput), /token-project api repos\/org\/repo\/commits/);
assert.match(watch("gh pr comment 123 -R org/repo -b ok"), /token-project api user/);
assert.match(watch("git push", sshOutput, { GIT_SSH_COMMAND: "ssh" }), /token-work api repos\/org\/repo/);
git("config", "core.sshCommand", "ssh -o ProxyCommand=invalid");
assert.match(watch("git push", sshOutput), /Unsupported Git SSH command/);
git("config", "--unset", "core.sshCommand");
console.log("OK   GitHub watcher remote and account selection");

for (const mode of ["event", "fallback", "quiet"]) {
  const output = watch("gh pr comment 123 -R org/repo -b ok", "", {
    WATCH_GITHUB_REVIEW_TIMEOUT: "15", WATCH_GITHUB_REVIEW_SETTLE: "0",
    WATCH_GITHUB_REVIEW_INTERVAL: mode === "event" ? "10" : "1", REVIEW_MODE: mode,
  }, 2);
  assert.match(output, /token-work event listen --resource https:\/\/github.com\/org\/repo\/pull\/123 /);
  assert.match(output, /review comment by alice.*inline reply/, mode);
}
console.log("OK   GitHub review events, unavailable listener and quiet stream");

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
assert.deepEqual(ctx.notified, [{ message: "shown", type: "info" }]);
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
  last_assistant_message: { role: "assistant", timestamp: 123, content: [{ type: "text", text: "the reply" }] },
  session_id: "omp-session",
  stop_hook_active: false,
};
const redraws = [];
ctx.ui.rerenderMessage = (timestamp) => redraws.push(timestamp);
ctx.ui.getLinkClicksAvailable = () => true;
const blocked = await fixture.handlers.session_stop(stop, ctx);
assert.equal(blocked.decision, "block");
assert.deepEqual(JSON.parse(blocked.reason), { reply: "the reply", prompt: "the prompt" });
assert.equal(await fixture.handlers.session_stop({ ...stop, stop_hook_active: true }, ctx), undefined);
console.log("OK   Stop block with the reply and prompt, passes when stop_hook_active");

const { render, scheme, link_activate: toggle } = fixture.handlers;
const text = "あ".repeat(39) + "𠮷\nhidden";
const row = { message: stop.last_assistant_message, text };
const url = `${scheme}:123`;
assert.equal(render({ ...row, message: { timestamp: 124 } }), undefined);
assert.equal(render(row), `[▸ Sent back by a Stop hook (click to show): ${"あ".repeat(39)}𠮷…](${url})`);
assert.ok(render({ ...row, text: "[x](other:1)" }).includes("\\[x\\]"));
toggle({ url: `${url}x` }, ctx);
toggle({ url }, ctx);
assert.equal(render(row), `[▾ Sent back by a Stop hook (click to hide): ${"あ".repeat(39)}𠮷…](${url})\n${text}`);
toggle({ url }, ctx);
assert.ok(!render(row).includes("hidden"));
assert.deepEqual(redraws, [123, 123, 123]);
ctx.ui.getLinkClicksAvailable = () => false;
assert.equal(render(row), undefined);
console.log("OK   rejected reply preview, toggle and fallback without link controls");

process.exit(failures ? 1 : 0);
