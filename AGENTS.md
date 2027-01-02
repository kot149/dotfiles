## Repository purpose

These are personal dotfiles managed by **chezmoi** (source of truth for files in `$HOME`) and **Nix Home Manager** (declarative package set). On macOS, **nix-darwin** is also used for system-level settings (source: `private_dot_config/nix-darwin/`, applied by `.chezmoiscripts/run_onchange_after_nix-darwin.sh.tmpl`). On Linux except NixOS, **System Manager** (numtide/system-manager) does the same for systemd units and `/etc` files (source: `private_dot_config/system-manager/`, applied by `.chezmoiscripts/run_onchange_after_system-manager.sh.tmpl`). NixOS owns its system services and daemon configuration. The repo targets macOS, Linux (including WSL), and Windows from a single source tree.

## How files map to `$HOME`

chezmoi rewrites filenames on apply. Key prefixes used in this repo:

- `dot_foo` → `~/.foo` (e.g. `dot_zshrc` → `~/.zshrc`, `dot_claude/` → `~/.claude/`)
- `private_foo` → `~/foo` with mode `0600`
- `readonly_foo` → read-only on apply
- `executable_foo` → `+x`
- `*.tmpl` → rendered through chezmoi's Go template engine (`.chezmoi.os`, `.chezmoi.arch`, `.chezmoi.username`, etc.); the `.tmpl` suffix is stripped
- `.chezmoiscripts/run_onchange_*` → re-run when their content hash changes (hashes of dependencies are embedded as comments at the top; `run_onchange_after_00_home-manager.sh.tmpl`, `run_onchange_after_nix-darwin.sh.tmpl` and `run_onchange_after_system-manager.sh.tmpl` hash every file under their source directory through `glob`, so adding or editing any file there re-triggers the switch and no hash list needs editing; the other scripts list their dependencies by hand). Scripts start with `#!/usr/bin/env bash` and `set -euo pipefail`; bodies shared by several scripts live in `.chezmoitemplates/scripts/` and are pulled in with `includeTemplate` and a `dict` of per-script values.
- `.chezmoitemplates/` → shared template snippets included via `{{ include "..." }}` (verbatim) or `{{ includeTemplate "..." }}` (rendered)

Per-OS file selection is controlled by `.chezmoiignore.tmpl` (gates `Library/**`, `AppData/**`, `winget.json`, etc. on `.chezmoi.os`).

Files **not** managed by chezmoi (no `dot_`/`private_`/etc. prefix, listed in `.chezmoiignore.tmpl`, or sitting at the repo root as plain docs) live only inside this repository and are never copied to `$HOME`. Notable examples:

- `./AGENTS.md` (this file): repo-level agent guidance, read directly from the repo by tools like Codex CLI / Claude Code. Edits take effect immediately; **do not** run `chezmoi apply` for it (it will say "not managed").
- `./README.md`, `justfile`, `.chezmoiignore.tmpl`, `.chezmoidata/`, `.chezmoiscripts/`, `.chezmoitemplates/`: chezmoi metadata / repo docs, not targets.

To check whether a given file is a chezmoi target, run `chezmoi target-path <source>` (prints the destination) or `chezmoi managed | grep <name>`.

## Applying changes after editing files (MANDATORY for agents)

Editing a managed file in this repo does **not** change anything in `$HOME`; chezmoi only syncs on `apply`. If you (the agent) edit a managed file here, you **must run `chezmoi apply -v <target>` yourself in the same turn**. Do not tell the user to run it; do not end the turn with "now run apply". The edit-then-apply pair is one atomic action. (Unmanaged files like `./AGENTS.md` skip this step; they are read straight from the repo.)

Rules:

- Always pass a target path. **Never** run a bare `chezmoi apply` — it may overwrite unrelated files.
- The target is the **destination path in `$HOME`**, not the source path in the repo. Translate the chezmoi filename prefixes to get it:
  - `dot_zshrc` → `chezmoi apply -v ~/.zshrc`
  - `dot_claude/modify_settings.json` → `chezmoi apply -v ~/.claude/settings.json`
  - `private_dot_config/yazi/yazi.toml` → `chezmoi apply -v ~/.config/yazi/yazi.toml`
  - `dot_local/bin/executable_hunk-pick` → `chezmoi apply -v ~/.local/bin/hunk-pick`
  - `foo.tmpl` → target is `foo` (drop the `.tmpl` suffix)
- If unsure of the target path, run `chezmoi target-path <source-path>` to resolve it before applying.
- If multiple files were edited, run `chezmoi apply -v` once per target path (not a single bare apply).
- After applying, mention only runtime steps the user still needs to take (e.g. reload the shell), not the apply itself.

Nix files need an extra switch step: a targeted `chezmoi apply -v <target>` does **not** run the `run_onchange_*` scripts, so after editing Home Manager files (`private_dot_config/home-manager/`, e.g. `common.nix.tmpl`) or nix-darwin files (`private_dot_config/nix-darwin/`), apply the target and then run the corresponding switch yourself in the same turn:

```sh
# Home Manager (after applying ~/.config/home-manager/<file>)
just hm-switch

# nix-darwin (after applying ~/.config/nix-darwin/<file>; needs sudo, may prompt the user)
nh darwin switch ~/.config/nix-darwin -H "$(hostname -s)"
```

```sh
# System Manager on Linux except NixOS (after applying ~/.config/system-manager/<file>; runs sudo, may prompt the user)
nix run --inputs-from ~/.config/system-manager system-manager -- switch --flake ~/.config/system-manager --sudo
```

The run_onchange scripts fall back to `nix run home-manager/master` / `nix run github:nix-darwin/nix-darwin#darwin-rebuild` when `nh` is not installed yet (first switch on a fresh machine).

herdr config needs a reload: after applying `~/.config/herdr/config.toml`, run the reload yourself in the same turn so the running session picks it up (no restart needed):

```sh
herdr server reload-config
```

## Common commands

Routine maintenance (chezmoi, skill revs, Home Manager, nix-darwin, Nix cleanup, plugin and tool upgrades, global bun / npm / pnpm / uv / cargo / go packages and their duplicates in Nix / apt / winget, tests) is collected in the root `justfile`. The `dots` alias (zsh and PowerShell) runs it from anywhere: `dots` lists the tasks, `dots update` pulls and applies the repo, and `dots update --all` (or `--full`) also runs `update-full`, the full update for the current OS. OS-specific tasks use just's `[macos]` / `[linux]` / `[unix]` / `[windows]` attributes. The `justfile` is not a chezmoi target (it is in `.chezmoiignore.tmpl`).

`just lint` (`scripts/lint.py`) runs shellcheck, ruff, nixfmt and oxlint, rendering the `.tmpl` sources for both macOS and Linux first. `ruff format` and `nixfmt` only report. oxlint is not in Home Manager (nixpkgs often has no cached darwin build); lint.py runs `bun x oxlint` unless an `oxlint` is on `PATH`. `just test` runs it.

`just doctor` (`scripts/doctor.py`) reports `.chezmoiignore.tmpl` entries with no source file, a Home Manager / nix-darwin run_onchange script without its hash glob, missing tools, Codex hooks with no trust entry or possibly stale trust, and unmanaged skill directories. `dots update --all` runs it last; `--no-home` skips the checks that read this machine's `$HOME`. A new repo-only root file needs both a `# General` entry in `.chezmoiignore.tmpl` and a name in `REPO_ONLY` in `scripts/doctor.py`.

`just ci-render` applies the source tree into a scratch directory with its own config and state (scripts and externals excluded), then parses the rendered agent configs with `scripts/render_check.py --destination`, which fails on a missing target unless `.chezmoiignore.tmpl` drops it on that OS. `.github/workflows/check.yml` runs it, `just test` and `just doctor --no-home` on Ubuntu, macOS and Windows; a tool a check needs must also be installed there. Locally, `just ci-render --override-data '{"chezmoi":{"os":"linux","kernel":{"osrelease":"generic"}}}'` renders as another OS.

Apply / diff / status (from anywhere):

```sh
chezmoi diff           # preview changes
chezmoi apply -v       # apply to $HOME (runs run_onchange_* scripts)
chezmoi status
chezmoi cd             # cd into this repo
chezmoi execute-template < file.tmpl   # render a template ad-hoc
```

Home Manager (invoked automatically by `.chezmoiscripts/run_onchange_after_00_home-manager.sh.tmpl` on non-Windows):

```sh
just hm-switch
```

The Home Manager flake lives at `private_dot_config/home-manager/` (rendered to `~/.config/home-manager/`). Edit `common.nix.tmpl` to change cross-platform packages; `linux-*.nix`, `darwin.nix`, `wsl.nix` for OS-specific bits. `local.nix` (gitignored, not in repo) is auto-included if present and can set `localDeny.packages = [ ... ]` to remove packages from the common set.

nix-darwin (macOS system-level settings; invoked automatically by `.chezmoiscripts/run_onchange_after_nix-darwin.sh.tmpl`):

```sh
nh darwin switch ~/.config/nix-darwin -H "$(hostname -s)"
```

The nix-darwin flake lives at `private_dot_config/nix-darwin/` (rendered to `~/.config/nix-darwin/`). Edit `darwin-configuration.nix.tmpl` for macOS system settings (`system.defaults.*`, `system.startup.*`, etc.) and `custom-user-preferences.nix` for Rectangle, DockDoor and AltTab preferences. **Home Manager** owns packages and user-level dotfile programs; **nix-darwin** owns macOS system settings and these app preferences.

System Manager (Linux systemd units and `/etc` files; invoked automatically by `.chezmoiscripts/run_onchange_after_system-manager.sh.tmpl`) lives at `private_dot_config/system-manager/` (rendered to `~/.config/system-manager/`). `system.nix.tmpl` applies to every Linux machine and disables userborn, so users and groups stay with the distro; `wsl.nix` is added on WSL and runs avahi plus nss-mdns for `.local` resolution, since the WSL DNS tunnel does not answer mDNS for other hosts. nss-mdns is registered in `/etc/ld.so.conf.d/` for the distro glibc, so Nix-built programs (which use Nix's glibc) still cannot resolve `.local`.

Mozkey (Mozc fork IME) keeps its settings in a binary protobuf, `config1.db` (`%USERPROFILE%\AppData\LocalLow\Mozc`, `~/Library/Application Support/Mozc`, or `~/.config/mozkey` on Linux). `private_dot_config/mozkey/` holds only the shared fields: `config.textproto` (protobuf text format against `scripts/mozkey/config.proto`, taken from Mozkey v1.1.0) and `roman.tsv` (`custom_roman_table`). `.chezmoiscripts/run_onchange_after_mozkey.*` runs `scripts/mozkey_config.py apply`, which replaces those fields in `config1.db` in place (keeping the Windows ACL), leaves the per-OS fields such as fonts and colors alone, and restarts the Mozkey server. After changing settings in Mozkey's GUI, `dots mozkey-capture` writes the listed fields back into the source; to manage another field, add it to `config.textproto` first (`dots mozkey-dump` prints every field).

Windows package list lives in `winget.json`: `winget export -o winget.json` / `winget import winget.json`.

## Configuration layering (important)

1. `.chezmoidata/*.toml` — repo-wide defaults, split by topic (`git.toml` for the git identity, `agent-permissions.toml` for the agent allow/deny lists, `agent-skills.toml` for the third-party skill entries, `agent-hooks.toml` for the agent hook registrations, `nix-binary-caches.toml`)
2. `~/.config/chezmoi/chezmoi.toml` — per-machine overrides (created by `.chezmoi.toml.tmpl` on `chezmoi init`); `[data]` here wins
3. `private_dot_config/git/create_config.machine.tmpl` → `~/.config/git/config.machine`, created only when absent and included by the shared `dot_gitconfig.tmpl` for per-host git settings (signing key paths, work email, `safe.directory`, etc.)

When adding new tunable values, prefer threading them through `.chezmoidata/` + chezmoi template prompts rather than hardcoding.

## Agent permission lists

`.chezmoidata/agent-permissions.toml` defines `agent_plain_allow`, `agent_shell_allow`, `agent_shell_allow_no_rtk`, `agent_shell_allow_js_scripts`, `agent_shell_allow_js_bins`, `agent_shell_allow_write` and `agent_shell_deny` arrays. `agent_shell_allow_js_scripts` holds package.json / deno.json script names, expanded for every JS package manager (`npm run X`, `pnpm X`, `yarn X`, `bun X`, `deno task X`, …); `agent_shell_allow_js_bins` holds `node_modules/.bin` executables, expanded to `npx X`, `bunx X`, `pnpm exec X`, `pnpm dlx X`, `yarn dlx X`, … plus the bare `X`. `.chezmoitemplates/agents/shell-permissions.tmpl` expands the shell lists once (JS script and bin prefixes, `/bin` and `/usr/bin` forms, `--help` / `--version`, `rtk`, `rtk proxy`, bare and `corepack` variants) into plain patterns, and `.chezmoitemplates/claude/settings.json.tmpl`, `.chezmoitemplates/opencode/opencode.json.tmpl`, `.chezmoitemplates/antigravity/settings.json.tmpl` and `dot_codex/rules/default.rules.tmpl` only format them. Codex `prefix_rule` patterns match leading argv tokens exactly, so the Codex template reads every `*` as empty to get a prefix that matches only commands the pattern matches too, and skips patterns with no such prefix (no trailing `*`, or a lone `*` before the last token), so Codex prompts for those, including the exact allow entries. A deny entry other than `<literal tokens> *` blocks more than its prefix rule, so Codex also skips every allow prefix that overlaps the deny's literal head (`rg`, `find`, `git diff`, `chezmoi diff`, `nix eval`, …) and prompts for those commands. Add new always-allowed read-only commands to `agent_shell_allow`; destructive patterns belong in `agent_shell_deny`. Entries in `agent_shell_allow` are emitted both bare and with an auto-generated `rtk <cmd>` variant; put commands that should be allowed **without** the `rtk` wrapper (e.g. `rtk` itself) in `agent_shell_allow_no_rtk`, which emits only the bare form.

A rule only stops a command when its own pattern matches, so a deny entry never narrows an allow entry. What goes into `agent_shell_allow`:

- Read-only **including every option it accepts**: an option that names a program to run (`git fetch --upload-pack`, `rg --pre`) or a file to write (`git diff --output`, `yq -i`) disqualifies the entry unless `agent_shell_deny` covers that option. Where a deny pattern would also hard-block ordinary commands (`curl -I … -o`, `git branch -v -D`, `uniq in out` and `xxd in out`, which write their second argument), list the exact read-only forms instead or leave the command out. The same applies to bundled short flags, which a trailing `*` always admits (`fd -HX rm`, `git grep -nO<cmd>`, `yq -yi`): that is why `fd`, `git grep` and `yq` are not allowed.
- No leading `*`. The shared template generates `<tool> --help` and `<tool> --version` for the first word of every entry instead. `-h` and `-V` prompt, as do `--help` / `--version` in Codex, where an exact command cannot be expressed.
- No mid-pattern `*`.
- No trailing `*` after a subcommand that accepts further subcommands, task names or shell statements (`gradle tasks`, `mvn …`, `adb shell …`, `pwsh -Command …`, `tmux list-panes`, where a lone `;` argument starts a second tmux command, `rtk pnpm`, which passes unknown subcommands through). List the exact forms instead.
- A tool whose dry run still evaluates project code (`make -n`, `just --evaluate`, `bundle list`, `gradle`) is accepted, the same way `cargo test` is. So are formatters and fixers that rewrite project files (`cargo fmt`, `ruff format`, `ruff check --fix`, `oxfmt`, the `format` script), since they only rewrite files inside the project.
- The PowerShell launcher forms (`pwsh -Command …`, `powershell -Command …`) are not allowed, since a quoted `;` runs a second statement; Claude Code on Windows prompts for them. Only the bare cmdlets are listed, for opencode's per-stage matching. Cmdlets that take a script block (`ForEach-Object`, `Where-Object`, `Select-Object`, `Sort-Object`, `Group-Object`, `Compare-Object`, `Format-List`, `Format-Table`, `Format-Wide`, `Format-Custom`) are listed without arguments or not at all, since the block runs arbitrary code.
- Every new wildcard entry gets a case in `tests/permissions.py`, which renders the Claude rules and checks commands against them. It also checks that no Codex rule blocks or allows more than the Claude rules.

Deny entries are anchored at the command name (no leading `*`). A `*` also matches spaces, so a pattern built around a single flag letter (`rm -*r* ~*`) catches ordinary paths such as `rm -f error.log .DS_Store`; spell out the flag forms instead (`rm *-rf ~*`, `sort -uo*`), and cover long-option abbreviations by prefix where the tool accepts them (getopt_long and git: `journalctl --rot`, `git fetch --upl=`). Each entry gets a `denied` case and, where it could catch an ordinary command, a `not_denied` case in `tests/permissions.py`. Known gaps: short-flag bundles other than the listed ones (`rm -rfv ~`, `chezmoi diff -vS <dir>`, `chezmoi status -vc <file>`), and `rm -rf *`, since a pattern cannot match a literal `*`. chezmoi's global flags (`--source`, `--config`, `--output`, `--pager` and their short forms) are denied only after the subcommand (`chezmoi * --source*`), where they would ride on an allowed entry such as `chezmoi diff *`; `chezmoi --source <dir> execute-template …` still prompts. `tree *-o *` is denied for GNU tree, where `-o` writes a file, and so also blocks eza's harmless `-o` (octal permissions).
Do not add `git -C * <subcommand>` style entries: a mid-pattern `*` also matches options such as `-c` or `--exec-path` inserted after the path. Claude Code instead runs `dot_claude/hooks/executable_rewrite-git-c.sh` (registered in place of `rtk hook claude`, which it calls itself), which rewrites `git -C <path> <args>` to `(cd <path> && git <args>)` so the plain `git <args>` rules apply. Codex and opencode prompt for `git -C`.

rtk rewrites shell commands to `rtk <cmd>` in all three agents: Claude Code through the hook above, Codex through its `rtk hook claude` entry in `.chezmoidata/agent-hooks.toml` (Codex accepts the same `updatedInput` output), and opencode through the plugin `private_dot_config/opencode/plugins/rtk.ts`, which calls `rtk rewrite`.

`agent_shell_allow_write` holds commands with side effects (`git add`, `git commit`, `git stash`, `herdr`) and only `.chezmoitemplates/opencode/opencode.json.tmpl` uses its expansion (`allowWrite` in the shared template). Claude Code and Codex keep prompting for those. `herdr` and `git stash` are listed per subcommand, not as `herdr *` / `git stash *`: `herdr pane run` and `herdr --machine` run arbitrary commands, and `git stash drop` / `clear` discard work.

opencode's matcher differs from Claude Code's in ways the template depends on:

- A compound command is parsed into its sub-commands (pipeline stages, `&&` / `;` segments) and **every** one must match an allow rule, or the whole call prompts. A bare `echo "---"` between two allowed commands is enough to trigger a prompt, which is why output cmdlets are in `agent_shell_allow`.
- Rules are matched in **file order, last match wins**, so since v2 the rules are one array with the broad allows first and the shared denies last, and `toJson` preserves that array order through the modify template's fromJson/toPrettyJson round trip. A pattern ending in ` *` also matches the command without arguments (`"git log *"` already matches bare `git log`), so no bare variants are emitted.
- `webfetch` and `websearch` accept only a plain `"allow"` / `"ask"` / `"deny"`, not per-pattern objects, so `agent_plain_allow`'s per-domain `WebFetch(domain:…)` entries have no opencode equivalent.
- Since v2, opencode resolves unmatched rules to `allow`, and `.chezmoitemplates/opencode/opencode.json.tmpl` does not consume the shared allow lists at all: `shell` / `edit` / `external_directory` allow everything, and the auto-approve plugin (see below) judges every resolved-allow call, so only the absolute boundaries stay static: the shared deny list (emitted last, so it always overrides) plus the read rules for `.env*` / `*/.ssh/*` — the judge skips `read`, `glob` and `grep`. New plugin registrations must be declared in the `plugins` array; a bare `opencode plugin add` run would be reverted by the next apply.

## Agent hooks

Every hook registration is one `[[agent_hooks]]` entry in `.chezmoidata/agent-hooks.toml`: the script `file`, its `runner` (`bash`, `uv-script`, `bun`, or `command` for a verbatim command such as `rtk hook claude`), optional `args`, and a `claude` / `codex` table per agent that registers it, holding the event, the optional matcher and any extra handler keys (`timeout`, `statusMessage`, `asyncRewake`). A `bridge` table also runs the hook in opencode and omp through their hook bridges (see below): `tools` lists the Claude tool names a tool event applies to (`Bash`, `Write`, `Edit`, `apply_patch`, `mcp`), and a Stop hook takes `bridge = {}`. `.chezmoitemplates/agents/hooks.tmpl` turns the entries into each agent's `hooks` object, grouping them by event and matcher in entry order, so both registrations are rendered from the one list. `just hooks-lint` (`scripts/check_agent_hooks.py`, also run by `just test`) checks that every entry's script exists for each agent, that every `bridge` table fits its event, that a hook registered for both agents is a one-line include of its body, and that every file in `dot_claude/hooks/` and `dot_codex/hooks/` is registered, except `python-runner.sh`.

A hook registered for both agents has its body in `.chezmoitemplates/agents/` and a one-line `{{ include ... }}` wrapper in `dot_claude/hooks/` and `dot_codex/hooks/`, so there is a single implementation per script. A Claude Code only hook (`rewrite-git-c.sh`, `remind-stop-background.sh`, `check-japanese-reply.sh`, `check-unverified-reply.py`, `check-reply-format.js`, `keep-cache-warm.sh`, `watch-github.sh`) is a plain file in `dot_claude/hooks/`. These support files are shared the same way but not registered:

- `textlint-rules/` (the textlint rules `check-writing-style.js` imports: `textlint-rule-ja-ai-phrasing.js`, `textlint-rule-no-italic.js`, `textlint-rule-ja-parallel-list.js` and `textlint-rule-no-pseudo-bullet.js`, the last skipped for `.txt` and JSON writes; `check-reply-format.js` applies all four to the final reply) → `~/.claude/hooks/textlint-rules/` and `~/.codex/hooks/textlint-rules/`
- `python-runner.sh` (resolves the interpreter for the inline Python parsers: `uv run --script` with `UV_PYTHON_DOWNLOADS=never`, then `python3`, then `python`; with none, it exits 0 so the hook passes the command through; `source`d by the bash hooks) → `~/.claude/hooks/` and `~/.codex/hooks/`

Both registrations are rendered from `.chezmoidata/agent-hooks.toml` by `.chezmoitemplates/agents/hooks.tmpl`, which `.chezmoitemplates/claude/settings.json.tmpl` and `.chezmoitemplates/codex/hooks.json.tmpl` call. Agent-specific details:

- Claude Code: events PreToolUse, PostToolUse, Stop and UserPromptSubmit. PreToolUse matchers name the tools `Bash`, `Write`, `Edit`, `mcp__*`.
- Codex CLI: merged into `~/.codex/hooks.json` by `dot_codex/modify_hooks.json`. A handler takes `command` (used on macOS/Linux) and `commandWindows` (used on Windows); they run the same script and differ only in quoting. On Windows the bash hooks run through Git Bash (`.git_bash_path`, default `C:/Program Files/Git/bin/bash.exe` installed by `Git.Git` in `winget.json`, overridable per machine in `~/.config/chezmoi/chezmoi.toml`); the bun and uv hooks call `bun` / `uv` directly. `matcher` is a regex against the tool name; Codex's shell tool is `Bash` or `Shell` and the matchers name both, but its file edits arrive as a single `apply_patch` tool whose `tool_input.command` is the patch document. `check-writing-style.js` parses that patch format, and `textlint-rules/` is materialized next to each copy by its own include wrapper.
- opencode: Home Manager installs v2 from `llmAgents.opencode2` under the `opencode` command. The permission template emits native v2 permissions (see above); local plugins use the v2 API, not the incompatible v1 hook object. A single file in `plugins/` is a server plugin; a TUI plugin is a subdirectory holding a `tui` entry (`plugins/ctrl-c-interrupt/tui.ts`, which makes ctrl+c interrupt a running session and exit otherwise, together with the keybinds in `modify_cli.json`). The hook bridge `private_dot_config/opencode/plugins/hook-bridge.ts.tmpl` is described under **Hook bridges** below. The auto-approve plugin lives in `private_dot_config/opencode/plugins/auto-approve/`, registered as `./plugins/auto-approve`, with its config in `private_dot_config/opencode/modify_auto-approve.json` (→ `~/.config/opencode/auto-approve.json`). Its behavior, TUI commands and option keys are in that directory's `README.md`.

Other tools (e.g. Orca IDE) also write hooks and settings into these files, so the agent config files are `modify_` templates that all render through `.chezmoitemplates/agents/merge-config.tmpl`: `~/.claude/settings.json`, `~/.codex/hooks.json`, `~/.codex/config.toml`, `~/.config/opencode/cli.json`, `~/.gemini/antigravity-cli/settings.json`, `~/.omp/agent/config.yml` (oh-my-pi; `setupVersion` is omp-owned and deliberately unmanaged, so omp's own rewrites survive every apply). Objects are merged at any depth (managed values win, arrays are replaced; yaml uses chezmoi's `fromYaml`/`toYaml`, which error loudly and sort keys, so applies are byte-stable). Hooks are merged per entry instead: every managed `command` gets a trailing `# chezmoi-managed` comment (`commandWindows` does not, since cmd.exe would pass it to the hook as arguments), and on apply the existing hooks carrying it are dropped and the managed ones re-added, so hooks from other tools are kept and hooks deleted from a template disappear. Do not write that marker by hand. A template pulled in with `includeTemplate` cannot call other shared templates, which is why the merge recurses through `merge-config.tmpl` itself.

omp loads `~/.omp/agent/extensions/patch-system-prompt.ts` at startup. The extension replaces the Cleanup instruction about documentation updates without copying the standard prompt. If upstream rewords the instruction, update the match in the extension.

`tests/` holds tests for the hooks, the permission lists, the config merge template and the skill rev updater, the parts that carry enough logic to regress. They are plain Bun scripts (not `bun test` files, because `bun test` cannot resolve the versioned import specifiers the hooks pin their dependencies with), a Bash script that pipes Codex `apply_patch`, JSON write and stdin-fed `gh` payloads into `check-writing-style.js`, and plain PEP 723 Python scripts that run the Bash hooks and `chezmoi execute-template` as subprocesses or import the script under test:

```sh
bun run tests/textlint-rule-ja-ai-phrasing.js   # the phrasing rule behind check-writing-style.js and check-reply-format.js
bun run tests/textlint-rule-no-italic.js   # the italic rule behind check-writing-style.js and check-reply-format.js
bun run tests/textlint-rule-ja-parallel-list.js   # the parallel-list rule behind check-writing-style.js and check-reply-format.js
bun run tests/textlint-rule-no-pseudo-bullet.js   # the pseudo-bullet rule behind check-writing-style.js and check-reply-format.js
bash tests/writing-style.sh   # apply_patch parsing, JSON writes and gh --input - bodies in check-writing-style.js
bun run tests/hook-bridge-opencode.js   # opencode tool mapping, ask, PostToolUse, Stop and rtk prefix handling in the hook bridge, and rtk.ts
bun run tests/hook-bridge-omp.js   # omp tool and edit-mode mapping, ask, PostToolUse and Stop in the hook bridge
uv run --no-python-downloads --script tests/hooks.py   # check-force-push.sh, check-github-api-write.sh, rewrite-git-c.sh, check-japanese-reply.sh, check-unverified-reply.py and check-reply-format.js
uv run --no-python-downloads --script tests/permissions.py   # rendered Claude allow / deny rules, Codex prefix rules and opencode gh api graphql rules
uv run --no-python-downloads --script tests/merge_config.py   # merge-config.tmpl fixtures
uv run --no-python-downloads --script tests/update_agent_skills.py   # rev rewrite and grouping in update_agent_skills.py
```

`merge-config.tmpl` fixtures live under `tests/fixtures/merge-config/<case>/`: each case is `managed` + `current` → `expected` (all `.json`, `.toml` or `.yaml`; yaml is parsed through chezmoi's own `fromYaml`, so no PyYAML dependency), with an empty `no-hooks` file for cases that do not pass `"hooks" true`. Each case is also re-rendered with `expected` as `current` and must stay unchanged.

Two Codex-specific details:

- **Blocking** requires JSON on stdout with `hookSpecificOutput.permissionDecision = "deny"` plus a non-empty `permissionDecisionReason`, and exit status 0. A non-zero exit only marks the hook as failed; it does not stop the tool call. Claude Code accepts the same JSON, which is why the shared scripts use it instead of `exit 2`.
- **Trust**: Codex will not run a user-level hook until it is trusted. The TUI prompts "Hooks need review" on the next launch and records the decision in `~/.codex/config.toml` as `[hooks.state."<hooks.json path>:<event>:<group>:<index>"]` with `trusted_hash`. The hash covers the handler as resolved for the current OS (`commandWindows` on Windows, `command` elsewhere), so **an edit to a handler requires re-trusting on the OSes where its resolved form changed** (a `codex exec` run silently skips untrusted hooks). This state is per-machine and is not managed by chezmoi.

### Hook bridges

opencode and omp run the Claude Code hooks whose entries have a `bridge` table through one bridge each: `private_dot_config/opencode/plugins/hook-bridge.ts.tmpl` (→ `~/.config/opencode/plugins/hook-bridge.ts`) and `private_dot_omp/private_agent/extensions/hook-bridge.ts.tmpl` (→ `~/.omp/agent/extensions/hook-bridge.ts`). On Windows only omp installs the bridge and uses `git_bash_path` for Bash. Their shared part, `.chezmoitemplates/agents/hook-bridge.ts`, is pulled in with `includeTemplate`: it bakes in the bridged entries, runs the installed copies from `~/.claude/hooks/` (falling back to `~/.codex/hooks/`) in parallel with the stdin JSON Claude Code sends, and reads their answers as Claude Code does (JSON decisions, exit 2 with stderr). A hook that cannot run, prints nothing or takes over 25 s lets the call through, since both agents fail a blocking handler after about 30 s. Each agent file maps its own tool calls onto Claude's `tool_name` / `tool_input`, and tool names mentioning Atlassian, Jira or Confluence become `mcp__<name>`.

| Claude event | opencode | omp |
| --- | --- | --- |
| PreToolUse | `ctx.tool.hook("execute.before")` throws on deny. An ask is kept for the call and `ctx.permission.hook("evaluate")` turns that call's permission check into a prompt, whatever the auto-approve gate decides. The reason goes into the request's `message`, which the v2.5.1 TUI does not show. | `tool_call` blocks on deny; an ask opens `ctx.ui.confirm` and blocks without a UI. |
| PostToolUse | `execute.after` appends `additionalContext` to the result; `systemMessage` is not shown. | `tool_result` returns it as `additionalContext` and shows `systemMessage` with `ctx.ui.notify`. |
| asyncRewake | `ctx.session.synthetic` with the hook's stderr when it exits 2. | `pi.sendMessage(..., { triggerTurn: true, deliverAs: "aside" })`. |
| Stop | `ctx.session.hook("experimental.idle")` continues the session with `ctx.session.synthetic`; the next idle reports `stop_hook_active`. | `session_stop` returns `decision: "block"`. |

opencode `shell` / `write` / `edit` / `patch` arguments become `Bash` / `Write` / `Edit` / `apply_patch` input, with v2's `path` as `file_path`, and an `rtk` / `rtk proxy` prefix is stripped from the command first, because `rtk.ts` may already have rewritten it and some hooks do not look past it. omp `bash` / `write` map directly; `edit` in replace mode becomes `Edit`, and its sloppy, hashline and patch payloads become a Codex patch whose added lines are the new text. Stop hooks read the user's prompt from `transcript_path`, so the bridge writes a two-line Claude-format transcript into a private temporary directory and removes it after the hooks finish. Claude Code specific hooks have no `bridge` table: `rewrite-git-c.sh` exists for Claude's permission rules, `remind-stop-background.sh` names Claude's background tools, and `keep-cache-warm.sh` refreshes Claude Code's 1h prompt cache (omp warms its cache itself).

## Agent skills

Skills live in two stores. `~/.agents/skills` is the shared store: Codex CLI reads it natively (alongside its own deprecated `~/.codex/skills`), as do opencode, Cursor, Gemini CLI and Amp. `~/.claude/skills` exists because Claude Code is the one agent with no `.agents/` awareness and no setting for extra skill roots, so anything Claude Code should see has to be materialized there as well. Nothing in this repo writes to `~/.codex/skills`.

Both stores are generated, never hand-synced and never symlinked together: a skill is declared or written **once** and the same definition materializes into every store that needs it. For self-authored skills the single source is the body under `.chezmoitemplates/agents/skills/`; for third-party skills it is the `[[agent_skills]]` entry, whose `agents` list names the target stores. `add-slash-command` (case 1 below) is the one exception: it is written twice, by hand.

Skills come from three places, and which one a skill belongs to decides where you edit it:

1. **Self-authored, single agent** — checked in under `dot_claude/skills/<name>/SKILL.md` (Claude Code) or `dot_agents/skills/<name>/SKILL.md` (shared store). Skills in the shared store carry `agents/openai.yaml`, which supplies Codex's TUI interface metadata and is ignored by agents that do not know it; `just skills-lint` reports a shared-store skill that lacks it. Scripts shipped with a skill need the `executable_` prefix.

   One skill sits here: `add-slash-command`, because the Claude Code copy (`dot_claude/commands/add-slash-command.md`) writes a slash-command file while the shared-store copy writes a Codex skill. The two produce different artifacts and cannot share a body, so both are maintained by hand.
2. **Self-authored, shared between agents** — body lives in `.chezmoitemplates/agents/skills/<name>.md` and each agent gets a one-line `{{ includeTemplate "agents/skills/<name>.md" . }}` wrapper named `SKILL.md.tmpl`, same pattern as the shared hooks. Scripts shipped with a shared skill follow the same pattern: body in `.chezmoitemplates/agents/<script>`, and each agent gets an `executable_<script>.tmpl` wrapper (e.g. `keychain-cred.sh`). This is the default for a new self-authored skill.

   A procedure needed by more than one skill body lives under `.chezmoitemplates/agents/skills/_shared/` and is pulled in by the bodies with `{{ includeTemplate "agents/skills/_shared/<name>.md" . }}`. There are three: `git-base.md` (base-branch / merge-base determination, used by `autosquash`, `fixup`, `reorganize-commits`, `resolve-conflict`), `user-choice.md` (the selection-prompt mapping, used by `autosquash`, `dedup`, `deep-review`, `fixup`, `issue-recon`, `loop-until-settled`, `pending-review-comments`, `pr-brief`, `release-notes`, `reorganize-commits`, `reply-pr-comments`, `resolve-conflict`, `resolve-pr-comments`), and `subagents.md` (the subagent mapping and its invariants, used by the skills listed under **Subagents** below). Every skill wrapper uses `includeTemplate`, with no exceptions. `include` inserts a file verbatim without rendering it, so a body that later grows a nested `_shared/` include would emit that directive as literal text into the installed `SKILL.md`. Using one spelling everywhere removes that failure mode. Snippets are numbered as sub-steps (`#### 2-1.` …), so each body supplies its own `### 2. ...` heading and intro before the include.

   A shared body must not hardcode one agent's tool names or call syntax. The repo settles this by naming the capability and mapping it onto each agent once, near the top of the body:

   - **User choice** — the body pulls in `_shared/user-choice.md` under an `## Asking the user to choose` heading, and the steps then say only "selection prompt" or "ask the user to choose". Never call the tool by name inline. `commit` is the exception: its stronger three-step wording is deliberate and stays in the body.
   - **Subagents** — the body pulls in `_shared/subagents.md`, which holds the Claude Code / Codex CLI mapping and the invariants that must hold either way (fresh context, read-only roles, no conversation context, sequential fallback). `deep-review`, `double-check`, `pr-brief`, `issue-recon` and `loop-until-settled` use it.
   - **Arguments** — the body refers to "the request" or "the user's request", never `$ARGUMENTS`. That token is a Claude Code slash-command convention; every other store reads `SKILL.md` as plain Markdown and shows it unsubstituted. Claude Code's `argument-hint` frontmatter is harmless elsewhere and stays.
   - **MCP tools** — refer to the server and the kind of operation ("Atlassian MCP のissue取得ツール"), not the tool id, since names differ per agent and some agents load tool schemas lazily.
   - **File and search tools** — say "read the file" / "search the repository", not `Read`/`Grep`/`Glob`/`Edit`.
   - **Paths into the skill's own directory** — write them relative to the skill root of whichever store the copy lives in (`~/.claude/skills` vs `~/.agents/skills`), never hardcode one.
3. **Third-party** — declared in `.chezmoidata/agent-skills.toml` as `[[agent_skills]]` and installed by `scripts/install_agent_skills.py` from a pinned GitHub tarball, which it reads once per repo however many skills and stores use it. `.chezmoiscripts/run_onchange_after_agent-skills.sh.tmpl` (`.ps1.tmpl` on Windows) runs it when `agent-skills.toml`, a patch or the script changes, so an ordinary `chezmoi apply` never touches the tarballs. The installer keeps the tarballs and an install state in `~/.cache/agent-skills/`, skips targets whose rev, path and patch are unchanged, replaces a changed skill directory as a whole, and removes the targets of entries dropped from the data file. The skill directories are not chezmoi targets. This is the cross-platform path: it works on Windows as-is (no symlinks, no Nix), unlike Home Manager, which is non-Windows only.

Adding a third-party skill:

```toml
[[agent_skills]]
repo = "owner/name"
rev = "<commit SHA>"      # gh api repos/owner/name/commits/HEAD --jq .sha
prefix = "skills"         # directory inside the repo holding the skills
names = ["skill-name"]    # one entry per skill dir under prefix
agents = ["claude", "agents"]   # one entry per target store; "claude" ->
                                # ~/.claude/skills, "agents" -> ~/.agents/skills
```

For a repo that keeps `SKILL.md` directly under `prefix` (or at the repo root, with `prefix = ""`) instead of in a per-skill subdirectory, add `flat = true`; `names` then holds the single target directory name.

Then `just skills-install` (or any `chezmoi apply`, through the run_onchange script). Each skill lands with `SKILL.md` at the root of its target directory. `dots update` and its full variants sync existing pins only. For upstream bumps use the shared `skills-update` skill. Unless asked for review only, the invoking agent reviews the complete patched diffs from `just skills-update`, runs `just skills-apply` with all eligible review IDs without asking for confirmation, and reports results afterward. IDs bind the target entries, upstream SHA and diff, not proof of review. The updater commits the bumps together unless `agent-skills.toml` already has edits or `--no-commit` is set. Entries sharing a `repo` are bumped together except those reported as `MISSING` at upstream HEAD. These keep their rev, so `just skills-lint` reports the split until the missing entry is removed.

A `PATCH CONFLICT` excludes only the affected skill. Try repairing the candidate patch, then proceed with the remaining diffs even if repair fails. When siblings advance, `patch_revs` records the affected skill's previous SHA until a reviewed update can include it again.

`dots skills-update` covers third-party `rev` freshness only. `just skills-lint` (`scripts/check_agent_skills.py`, also run by `just test`) checks the rest: wrapper shape and target, store parity, orphan templates, `name` against the directory name, `agents/openai.yaml` presence, and the `agents` values and `rev` shape in `[[agent_skills]]`. `just render-check` (`scripts/render_check.py`) renders the agent config targets with `chezmoi cat` and checks that the output parses as JSON / TOML / Nix; it runs inside `just test`.

Two things not managed here:

- **Claude Code plugins** supply their own skills. The enabled `cloudflare@cloudflare` marketplace covers the whole `cloudflare/skills` set for Claude, so those are the one exception to listing both stores: they are declared for `agents = ["agents"]` only, which keeps them from showing up twice for Claude Code (once as `cloudflare:<name>` from the plugin, once as `<name>` from the store). Codex has its own plugin system (`codex plugin add/list`, `codex plugin marketplace`) but it does not consume Claude Code marketplaces, so Codex gets those skills through `[[agent_skills]]` instead.
- An OS-specific skill is gated in `.chezmoiignore.tmpl`, not just described as such in its body: `keychain-credentials` reads macOS Keychain items through the `security` CLI, so it installs on macOS only. A path listed in `.chezmoiignore.tmpl` cannot also be cleaned up through `.chezmoiremove`: ignoring it drops it from the target state, so chezmoi neither creates nor removes it. A copy a machine already has from before the gate has to be deleted by hand.
- Skill directories in either store that this repo does not define are reported by `just skills-drift` (`scripts/check_agent_skills.py --home`), which scans `$HOME`; `just test` does not run it. `synced` is allowed in both stores by the script (`UNMANAGED_OK`), since it is Claude Code's own first-party skill set, which it installs and updates itself. Machine-local skills that are not checked in are listed in `~/.config/chezmoi/agent-skills-unmanaged.txt` (one name per line, `#` comments allowed; not managed by chezmoi).
- The **`skills` CLI** (`npx skills add`, vercel-labs) installs into `~/.agents/skills` too, tracked in a per-machine `~/.agents/.skill-lock.json`, and symlinks the non-`.agents` agent directories (Claude Code) at it. Use it to *discover* skills, then transcribe the pick into `[[agent_skills]]`. Do not leave a skill installed that way: the copy is per-machine, invisible to `chezmoi status`, pinned by a separate lock file, and it writes to the same directory names this repo manages.

## Claude Code mods

Claude Code mods (plugins with a hooks module) live in `dot_claude/mods/<name>/` (→ `~/.claude/mods/<name>/`), and the `env` block of `.chezmoitemplates/claude/settings.json.tmpl` names each folder in `CLAUDE_CODE_PLUGIN_DIRS` (separated by the platform's path-list separator), so every session loads them from disk. `collapse-diff` folds Edit / Write diffs into a clickable one-line summary. `prompt-nav` draws one bar per sent prompt in the band above the input (hover previews it, a click scrolls the transcript to it). It sits in the band rather than floating at the transcript's edge from `BesidePrompt`, since a transcript scroll needs a `Button` press and a `Client`'s click there is refused as `not person-initiated`. `custom-user-message` redraws each prompt the person sent as a themed card button (terminal only, since `$.session.load` refuses other surfaces) that opens a Rewind / Fork / Copy row right under it, rather than `$.ui.ask`, whose dialog sits at the bottom out of view; Rewind only rewinds the conversation, not file edits. It redraws the row from `e.props.text` because a `Button` refuses the engine's own row as a child. `hide-rejected-reply` folds the reply a Stop hook sent back (the text rows after its last tool call, before a `Stop hook feedback:` row) into one clickable line. It finds those rows by reading the end of the transcript file while assistant rows draw, since a plugin ahead of the mods (`cc-plugin-sec-default`) passes `classic.Stop` and `session.append` on past them, and it writes its state from a `$.clock.after` callback, because a render hook may not write state. `claude plugin test ~/.claude/mods/<name>` runs a mod's tests; the engine writes `.claude-plugin/types/` beside each mod on load, which chezmoi leaves unmanaged.

## User-level agent instructions

Per-agent global instruction files live under each agent's config directory and are distinct from this repo-level `AGENTS.md`:

- `dot_claude/CLAUDE.md.tmpl` → `~/.claude/CLAUDE.md` (Claude Code, applies to *all* projects)
- `dot_codex/AGENTS.md.tmpl` → `~/.codex/AGENTS.md` (Codex CLI, applies to *all* projects)
- `dot_agents/AGENTS.md.tmpl` → `~/.agents/AGENTS.md`
- `private_dot_config/opencode/AGENTS.md.tmpl` → `~/.config/opencode/AGENTS.md`

All start with `{{ include ".chezmoitemplates/agents/common.md" }}`, and the Claude one adds a "Claude Code specific" section. omp reads `~/.agents/AGENTS.md`, so it needs no separate path. Claude Code, Codex CLI and opencode do not read that file, so each needs its own path above. Put shared content in `.chezmoitemplates/agents/common.md` and edit the `.tmpl` wrappers only for agent-specific additions. These are chezmoi targets: after editing, apply each affected target. Edit this file (`AGENTS.md`) for repo-specific guidance.
