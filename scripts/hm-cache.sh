#!/usr/bin/env bash
set -euo pipefail

export NIX_CONFIG="${NIX_CONFIG:-}
extra-experimental-features = flakes nix-command"
if ! command -v jq >/dev/null; then
  exec nix shell github:nixos/nixpkgs/nixpkgs-unstable#jq -c bash "$0" "$@"
fi
cd "$HOME/.config/home-manager"
if [[ ${1:-} == update ]]; then
  nix flake update
elif [[ ! -f flake.lock ]]; then
  nix flake lock
fi

system=$(nix eval --impure --raw --expr builtins.currentSystem)
rev=$(jq -er '.nodes as $n | $n[$n.root.inputs.nixpkgs].locked.rev' flake.lock)
state=cached-packages.json
old='{}'
if [[ -f $state ]]; then
  old=$(cat "$state")
  if [[ ${1:-} != update && $(jq -r .rev <<< "$old") == "$rev" &&
        $(jq -r .system <<< "$old") == "$system" &&
        -d $(jq -r '.packages["fresh-editor"].path' <<< "$old") &&
        -d $(jq -r '.packages["codebase-memory-mcp"].path' <<< "$old") ]]; then
    exit 0
  fi
fi

# Only main-branch builds from this repository may supply a fallback revision.
artifacts=''
select_package() {
  local package=$1 candidate prefix timestamp
  if try_revision "$package" "$rev"; then return; fi
  if [[ -z $artifacts ]] && command -v gh >/dev/null; then
    artifacts=$(gh api 'repos/kot149/dotfiles/actions/artifacts?per_page=100' --jq '
      [.artifacts[] | select(.expired == false and .workflow_run.head_branch == "main" and
        .workflow_run.head_repository_id == .workflow_run.repository_id)] | .[].name' || true)
  fi
  prefix="nix-$system-$package-"
  while read -r timestamp candidate; do
    [[ $candidate != "$rev" ]] || continue
    if try_revision "$package" "$candidate" "$timestamp"; then return; fi
  done < <({
    sed -nE "s/^$prefix([0-9]+)-([0-9a-f]{40})$/\\1 \\2/p" <<< "$artifacts"
    jq -r --arg p "$package" '.packages[$p] | select(.rev) | [.lastModified // 0, .rev] | @tsv' <<< "$old"
  } | sort -rn | awk '!seen[$2]++')
  # Stable is a bootstrap fallback, not a newer revision of unstable.
  if try_revision "$package" nixos-26.11 0; then return; fi
  echo "No cached build for $package on $system" >&2
  exit 1
}

try_revision() {
  local package=$1 candidate=$2 path locked
  locked=$(nix flake metadata --json "github:nixos/nixpkgs/$candidate" | jq -ec '.locked | {rev, narHash, lastModified}') || return 1
  candidate=$(jq -r .rev <<< "$locked")
  # Realize the full closure before selecting it, with both local and remote builders disabled.
  path=$(nix build --no-link --print-out-paths --max-jobs 0 --builders '' \
    --option narinfo-cache-negative-ttl 0 "github:nixos/nixpkgs/$candidate#$package" </dev/null 2>"$tmp") || {
      if grep -q 'local builds are disabled' "$tmp"; then
        echo "$package: no substitute at $candidate" >&2
      else
        cat "$tmp" >&2
      fi
      return 1
    }
  echo "$package: $path" >&2
  result=$(jq -c --arg p "$package" --arg path "$path" --argjson lock "$locked" --arg priority "${3:-}" \
    '.packages[$p] = ($lock + {path: $path}) | if $priority == "0" then .packages[$p].lastModified = 0 else . end' <<< "$result")
}

result=$(jq -nc --arg rev "$rev" --arg system "$system" '{rev: $rev, system: $system}')
tmp=$(mktemp "$state.XXXXXX")
trap 'rm -f "$tmp"' EXIT
select_package fresh-editor
select_package codebase-memory-mcp
jq . <<< "$result" > "$tmp"
mv "$tmp" "$state"
