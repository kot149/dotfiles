// Shared core of the opencode and omp hook bridges, rendered into each with includeTemplate (dict "hooks" .agent_hooks). It runs the hook scripts installed in ~/.claude/hooks (or ~/.codex/hooks) with the stdin JSON Claude Code sends and reads their answers the way Claude Code does. The hook list is the entries in .chezmoidata/agent-hooks.toml that have a bridge table.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import path from "node:path"

type Hook = {
  name: string
  file: string
  runner: string
  args: string[]
  event: string
  tools: string[]
  async: boolean
  timeout: number
}
type Runnable = Hook & { argv: string[] }
type Outcome = { code: number | null; stdout: string; stderr: string }
type Decision = { decision: "deny" | "ask"; reason: string }

{{- $hooks := list }}
{{- range .hooks }}
{{-   if hasKey . "bridge" }}
{{-     $table := .bridge }}
{{-     $hooks = append $hooks (dict "name" .name "file" .file "runner" .runner "args" (get . "args" | splitList " " | compact) "event" .claude.event "tools" (get $table "tools" | default list) "async" (get .claude "asyncRewake" | default false) "timeout" (get .claude "timeout" | default 0)) }}
{{-   end }}
{{- end }}

const HOOKS: Hook[] = {{ $hooks | toJson }}

// A project's dev shell can put another Bun first on PATH, and Bun versions do not share a manifest cache format, so prefer the Home Manager Bun.
const BUN =
  [".nix-profile/bin/bun", ".local/state/nix/profiles/home-manager/home-path/bin/bun"]
    .map((rel) => path.join(homedir(), rel))
    .find((candidate) => existsSync(candidate)) ?? "bun"

const LAUNCHERS: Record<string, string[]> = {
  bash: ["bash"],
  "uv-script": ["uv", "run", "--no-python-downloads", "--script"],
  // Without --prefer-offline, Bun's auto-install re-fetches stale npm manifests on every hook run.
  bun: [BUN, "run", "--prefer-offline"],
}
const HOOK_DIRS = [".claude/hooks", ".codex/hooks"].map((dir) => path.join(homedir(), dir))
// Both agents give a blocking handler about 30 s; a hook that has not answered by then lets the call through.
const SYNC_TIMEOUT_MS = 25_000

function resolveHooks(tag: string): Runnable[] {
  return HOOKS.flatMap((hook) => {
    const file = HOOK_DIRS.map((dir) => path.join(dir, hook.file)).find((p) => existsSync(p))
    const launcher = LAUNCHERS[hook.runner]
    if (!file || !launcher) {
      console.warn(`[${tag}] ${hook.file} not found in ${HOOK_DIRS.join(" or ")}; skipped`)
      return []
    }
    return [{ ...hook, argv: [...launcher, file, ...hook.args] }]
  })
}

/** The hooks for a Claude Code event; for tool events, those registered for the Claude tool name (`mcp` stands for every MCP tool). */
function hooksFor(hooks: Runnable[], event: string, toolName?: string): Runnable[] {
  const key = toolName?.startsWith("mcp__") ? "mcp" : toolName
  return hooks.filter((hook) => hook.event === event && (key === undefined || hook.tools.includes(key)))
}

// Claude Code only matches the Atlassian MCP write tools; other agents name MCP tools differently, so any tool naming Atlassian counts.
const ATLASSIAN_TOOL = /jira|confluence|atlassian/i

function mcpToolName(tool: string): string | undefined {
  if (!ATLASSIAN_TOOL.test(tool)) return undefined
  return tool.startsWith("mcp__") ? tool : `mcp__${tool}`
}

function spawnHook(hook: Runnable, payload: string, cwd: string) {
  return Bun.spawn(hook.argv, { cwd, stdin: new Blob([payload]), stdout: "pipe", stderr: "pipe" })
}

async function runHook(hook: Runnable, payload: string, cwd: string, tag: string): Promise<Outcome | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const proc = spawnHook(hook, payload, cwd)
    const done = Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
    // A grandchild can keep the pipes open after the hook is killed, so the read races the timeout too.
    const timedOut = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => {
        proc.kill()
        console.warn(`[${tag}] ${hook.name} timed out after ${SYNC_TIMEOUT_MS} ms`)
        resolve(undefined)
      }, SYNC_TIMEOUT_MS)
    })
    const result = await Promise.race([done, timedOut])
    if (!result) return undefined
    const [stdout, stderr, code] = result
    return { code, stdout, stderr }
  } catch (error) {
    console.warn(`[${tag}] ${hook.name} failed to run: ${error}`)
    return undefined
  } finally {
    clearTimeout(timer)
  }
}

const running = new Set<ReturnType<typeof spawnHook>>()

/** Starts an asyncRewake hook. When it exits 2, `wake` gets its stderr, as Claude Code would wake the model with it. */
function startAsyncHook(hook: Runnable, payload: string, cwd: string, tag: string, wake: (text: string) => void) {
  let proc: ReturnType<typeof spawnHook>
  try {
    proc = spawnHook(hook, payload, cwd)
  } catch (error) {
    console.warn(`[${tag}] ${hook.name} failed to run: ${error}`)
    return
  }
  running.add(proc)
  const timer = hook.timeout > 0 ? setTimeout(() => proc.kill(), hook.timeout * 1000) : undefined
  const stderr = new Response(proc.stderr).text()
  void new Response(proc.stdout).text().catch(() => "")
  void Promise.all([proc.exited, stderr])
    .then(([code, text]) => {
      if (code === 2 && text.trim()) wake(text.trim())
    })
    .catch((error) => console.warn(`[${tag}] ${hook.name} failed: ${error}`))
    .finally(() => {
      clearTimeout(timer)
      running.delete(proc)
    })
}

function stopAsyncHooks() {
  for (const proc of running) proc.kill()
  running.clear()
}

function parseJson(text: string): Record<string, any> | undefined {
  if (!text.trim()) return undefined
  try {
    const value = JSON.parse(text)
    return value && typeof value === "object" ? value : undefined
  } catch {
    return undefined
  }
}

/** A PreToolUse answer: exit 2 blocks with stderr, as does a JSON deny; ask is left to the bridge. */
function preToolDecision(out: Outcome | undefined): Decision | undefined {
  if (!out) return undefined
  if (out.code === 2) return { decision: "deny", reason: out.stderr.trim() }
  const json = parseJson(out.stdout)
  const decision = json?.hookSpecificOutput?.permissionDecision
  if (decision === "deny" || decision === "ask") {
    return { decision, reason: String(json?.hookSpecificOutput?.permissionDecisionReason ?? "") }
  }
  if (json?.decision === "block") return { decision: "deny", reason: String(json.reason ?? "") }
  return undefined
}

/** The context a PostToolUse hook gives the model: additionalContext, or stderr on exit 2. */
function postToolContext(out: Outcome | undefined): string | undefined {
  if (!out) return undefined
  if (out.code === 2) return out.stderr.trim() || undefined
  const context = parseJson(out.stdout)?.hookSpecificOutput?.additionalContext
  return typeof context === "string" && context.trim() ? context : undefined
}

/** The systemMessage a hook shows the user, as Claude Code does in its transcript. */
function userMessage(out: Outcome | undefined): string | undefined {
  if (!out || out.code === 2) return undefined
  const message = parseJson(out.stdout)?.systemMessage
  return typeof message === "string" && message.trim() ? message : undefined
}

/** The reason a Stop hook blocks the stop with, if it does. */
function stopReason(hook: Runnable, out: Outcome | undefined): string | undefined {
  if (!out) return undefined
  if (out.code === 2) return out.stderr.trim() || `${hook.name} blocked the stop`
  const json = parseJson(out.stdout)
  if (json?.decision !== "block") return undefined
  return String(json.reason ?? "") || `${hook.name} blocked the stop`
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .filter((block) => block && typeof block === "object" && block.type === "text" && typeof block.text === "string")
    .map((block) => block.text as string)
    .join("\n")
}

/** Stop hooks read the last user prompt from a Claude Code transcript, so the bridge writes a two-line one into a private temporary directory and removes it once `run` settles. */
async function withTranscript<T>(prompt: string, reply: string, run: (file: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(path.join(tmpdir(), "agent-hook-bridge-"))
  try {
    const file = path.join(dir, "transcript.jsonl")
    const lines = [
      { type: "user", message: { role: "user", content: prompt } },
      { type: "assistant", message: { role: "assistant", content: reply } },
    ]
    writeFileSync(file, lines.map((line) => JSON.stringify(line)).join("\n") + "\n", { mode: 0o600 })
    return await run(file)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
