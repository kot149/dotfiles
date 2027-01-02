#!/usr/bin/env bash
set -euo pipefail

read -r name target < <(niri msg --json workspaces | jq -r '
    .[] | select(.is_focused and .active_window_id == null and (.name // "" | test("^ws-[0-9]+$")))
    | [.name, (if .idx == 1 then 2 else .idx - 1 end)] | @tsv
') || exit 0

# Niri keeps the active workspace even after its name is removed.
niri msg action focus-workspace --skip-animation "$target"
niri msg action unset-workspace-name "$name"
