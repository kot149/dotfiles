#!/usr/bin/env bash
set -euo pipefail

# Keep all actions on the same window even if focus changes mid-snap.
id=$(niri msg --json focused-window | jq -r '.id // empty')
[[ -n $id ]] || exit 0

niri msg action move-window-to-floating --id "$id"
niri msg action set-window-width --id "$id" 50%
niri msg action set-window-height --id "$id" 100%
niri msg action move-floating-window --id "$id" -x "$1" -y 0
