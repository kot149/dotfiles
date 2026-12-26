# Maintenance tasks for these dotfiles. Run from anywhere through the `dots` shell alias, which points just at this file; recipes run in this directory.

set windows-shell := ["pwsh", "-NoLogo", "-NoProfile", "-Command"]

uv_script := "uv run --no-python-downloads --script"
# pwsh needs `&` to run a quoted path as a command.
dots := (if os_family() == "windows" { "& " } else { "" }) + quote(just_executable()) + " --justfile " + quote(justfile())

# List the tasks
default:
    @just --justfile '{{ justfile() }}' --list

# Pull the dotfiles repo and apply it, then update Nix, tools and global packages
[group('all')]
[macos]
update-full: update hm-update darwin-update sheldon-update mise-upgrade gh-ext-upgrade pkgs-update doctor

# Pull the dotfiles repo and apply it, then update Nix, tools and global packages
[group('all')]
[linux]
update-full: update hm-update sheldon-update mise-upgrade gh-ext-upgrade pkgs-update doctor

# Pull the dotfiles repo and apply it, then update Nix, tools and global packages
[group('all')]
[windows]
update-full: update gh-ext-upgrade pkgs-update doctor

# Apply the source state to $HOME (extra args go to chezmoi apply)
[group('chezmoi')]
apply *args:
    chezmoi apply {{ args }}

# Pull the dotfiles repo and apply it; with --all or --full, run update-full instead
[group('chezmoi')]
update *flags:
    {{ if flags =~ '^(--all|--full)?$' { "" } else { error("usage: dots update [--all|--full]") } }}
    {{ if flags == "" { "chezmoi update" } else { dots + " update-full" } }}

# Pull the dotfiles repo without applying it
[group('chezmoi')]
pull:
    git pull

# Show what apply would change
[group('chezmoi')]
diff *args:
    chezmoi diff {{ args }}

# List targets that differ from the source state
[group('chezmoi')]
status:
    chezmoi status

# Report third-party agent skills whose pinned rev is behind upstream
[group('skills')]
skills-check:
    {{ uv_script }} scripts/update_agent_skills.py --check

# Print patched diffs and review IDs for the /skills-update skill
[group('skills')]
skills-update:
    {{ uv_script }} scripts/update_agent_skills.py

# Apply and install the updates approved in /skills-update
[group('skills')]
skills-apply +reviews:
    {{ if reviews =~ '^([a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+@[0-9a-f]{64})( [a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+@[0-9a-f]{64})*$' { "" } else { error("expected review IDs from skills-update") } }}
    {{ uv_script }} scripts/update_agent_skills.py --reviewed {{ reviews }}
    {{ uv_script }} scripts/install_agent_skills.py

# Install the third-party agent skills into ~/.claude/skills and ~/.agents/skills
[group('skills')]
skills-install:
    {{ uv_script }} scripts/install_agent_skills.py

# Check the agent-skill tree: wrappers, store parity, frontmatter, agent_skills
[group('skills')]
skills-lint:
    {{ uv_script }} scripts/check_agent_skills.py

# Report skill directories in ~/.claude/skills and ~/.agents/skills that this repo does not manage
[group('skills')]
skills-drift:
    {{ uv_script }} scripts/check_agent_skills.py --home

# Write ~/.config/mozkey into Mozkey's config1.db and restart its server
[group('mozkey')]
mozkey-apply:
    {{ uv_script }} scripts/mozkey_config.py apply

# Copy the managed fields of Mozkey's config1.db back into private_dot_config/mozkey
[group('mozkey')]
mozkey-capture:
    {{ uv_script }} scripts/mozkey_config.py capture
    chezmoi apply -v ~/.config/mozkey

# Print every field of Mozkey's config1.db as protobuf text format
[group('mozkey')]
mozkey-dump:
    {{ uv_script }} scripts/mozkey_config.py dump

# Rebuild the Home Manager generation without updating flake inputs
[group('nix')]
[unix]
hm-switch:
    bash scripts/hm-cache.sh
    nh home switch ~/.config/home-manager/ -c default

# Update the Home Manager flake inputs and rebuild
[group('nix')]
[unix]
hm-update:
    bash scripts/hm-cache.sh update
    nh home switch ~/.config/home-manager/ -c default

# Update the nix-darwin flake inputs and rebuild
[group('nix')]
[macos]
darwin-update:
    nh darwin switch ~/.config/nix-darwin -H "$(hostname -s)" -u

# Delete Nix generations older than 30 days, keeping the latest one
[group('nix')]
[unix]
nix-clean:
    nh clean all --keep-since 30d --keep-one

# Update zsh plugins (through the sheldon wrapper in .zshrc)
[group('tools')]
[unix]
sheldon-update:
    zsh -ic 'sheldon lock --update'

# Upgrade the tools in the global mise config
[group('tools')]
[unix]
mise-upgrade:
    mise upgrade

# List globally installed bun / npm / pnpm / uv / cargo / go packages
[group('tools')]
pkgs-list *managers:
    {{ uv_script }} scripts/global_packages.py list {{ managers }}

# Update globally installed bun / npm / pnpm / uv / cargo / go packages
[group('tools')]
pkgs-update *managers:
    {{ uv_script }} scripts/global_packages.py update {{ managers }}

# Find commands installed by both bun / npm / pnpm / uv / cargo / go and Nix / apt / winget / others
[group('tools')]
pkgs-dupes:
    {{ uv_script }} scripts/duplicate_packages.py

# Upgrade gh CLI extensions
[group('tools')]
gh-ext-upgrade:
    gh extension upgrade --all

# Upgrade winget packages (run by hand; not part of update)
[group('tools')]
[windows]
winget-upgrade:
    winget upgrade --all

# Upgrade apt packages (run by hand; not part of update)
[group('tools')]
[linux]
apt-upgrade:
    sudo apt-get update
    sudo apt-get upgrade

# Render the agent config templates and check that the output parses
[group('dev')]
render-check:
    {{ uv_script }} scripts/render_check.py

# Lint everything, or select languages/files (e.g. lint --only python scripts/)
[group('dev')]
[positional-arguments]
lint *args:
    #!/usr/bin/env bash
    exec {{ uv_script }} scripts/lint.py "$@"

# Install a POSIX hook compatible with the global Git hook dispatcher
[group('dev')]
hooks-install:
    #!/bin/sh
    set -eu
    hooks_dir=$(git rev-parse --git-common-dir)/hooks
    mkdir -p "$hooks_dir"
    cp scripts/pre-commit.sh "$hooks_dir/pre-commit"
    chmod +x "$hooks_dir/pre-commit"

# Report stale ignore entries, missing Nix hash globs, missing tools, Codex hook trust and skill drift (extra args go to the script)
[group('dev')]
doctor *args:
    {{ uv_script }} scripts/doctor.py {{ args }}

# Apply the source tree into a scratch directory without scripts and externals, then parse the agent configs (extra args go to chezmoi, e.g. --override-data)
[group('dev')]
[positional-arguments]
ci-render *args:
    #!/usr/bin/env bash
    set -uo pipefail
    tmp=$(mktemp -d)
    trap 'rm -rf "$tmp"' EXIT
    # Git Bash hands out /tmp/... paths that the Windows chezmoi binary cannot open.
    if command -v cygpath >/dev/null; then tmp=$(cygpath -m "$tmp"); fi
    mkdir "$tmp/home"
    printf "sourceDir = '%s'\n" '{{ justfile_directory() }}' > "$tmp/chezmoi.toml"
    # User args come first so they cannot override the isolation flags.
    cz=(chezmoi "$@" --config "$tmp/chezmoi.toml" --persistent-state "$tmp/state.boltdb" --cache "$tmp/cache" --destination "$tmp/home")
    os=$("${cz[@]}" execute-template '{{{{ .chezmoi.os }}') || exit 1
    "${cz[@]}" apply --exclude scripts,externals || exit 1
    {{ uv_script }} scripts/render_check.py --destination "$tmp/home" --os "$os"

# Check .chezmoidata/agent-hooks.toml against the hook files in dot_claude/hooks and dot_codex/hooks
[group('dev')]
hooks-lint:
    {{ uv_script }} scripts/check_agent_hooks.py

# Run skills-lint, hooks-lint, render-check, lint and the tests under tests/
[group('dev')]
test:
    #!/usr/bin/env bash
    status=0
    '{{ just_executable() }}' --justfile '{{ justfile() }}' skills-lint || status=1
    '{{ just_executable() }}' --justfile '{{ justfile() }}' hooks-lint || status=1
    '{{ just_executable() }}' --justfile '{{ justfile() }}' render-check || status=1
    '{{ just_executable() }}' --justfile '{{ justfile() }}' lint || status=1
    for recipe in test-textlint test-skills-update test-skills-install test-writing-style test-hook-bridge test-hooks test-git-hooks test-file-suggestion test-merge-config test-permissions test-lint; do
        '{{ just_executable() }}' --justfile '{{ justfile() }}' "$recipe" || status=1
    done
    exit $status

# Test the writing-style textlint rules
[group('test')]
test-textlint:
    bun run tests/textlint-rule-ja-ai-phrasing.js
    bun run tests/textlint-rule-no-italic.js
    bun run tests/textlint-rule-ja-parallel-list.js
    bun run tests/textlint-rule-no-pseudo-bullet.js

# Test third-party skill rev updates
[group('test')]
test-skills-update:
    {{ uv_script }} tests/update_agent_skills.py

# Test third-party skill installation
[group('test')]
test-skills-install:
    {{ uv_script }} tests/install_agent_skills.py

# Test writing-style hook target extraction
[group('test')]
test-writing-style:
    bash tests/writing-style.sh

# Test the opencode and omp hook bridges
[group('test')]
test-hook-bridge:
    bun run tests/hook-bridge-opencode.js
    bun run tests/hook-bridge-omp.js

# Test shell hooks
[group('test')]
test-hooks:
    {{ uv_script }} tests/hooks.py

# Exercise Git hooks with a disposable home and local remotes
[group('test')]
test-git-hooks:
    bash tests/git-hooks.sh

# Test file suggestions
[group('test')]
test-file-suggestion:
    {{ uv_script }} tests/file_suggestion.py

# Test agent config merging
[group('test')]
test-merge-config:
    {{ uv_script }} tests/merge_config.py

# Test agent permission rules
[group('test')]
test-permissions:
    {{ uv_script }} tests/permissions.py

# Test lint source selection
[group('test')]
test-lint:
    {{ uv_script }} tests/lint.py
