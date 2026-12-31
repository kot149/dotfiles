#!/bin/sh
# Machine-only policy. Do not read identity rules from the repository being checked.
policy=$HOME/.config/git/identity-guard.conf
if [ ! -e "$policy" ]; then
	return 0
fi

setting() {
	value=$(git config --file "$policy" --get-all "$section.$1") && [ -n "$value" ] || {
		printf 'Missing or invalid %s.%s in %s\n' "$section" "$1" "$policy" >&2
		return 1
	}
	printf '%s' "$value" | tr '[:upper:]' '[:lower:]'
}

select_blocked_identity() {
	# Named workspaces take precedence over the default guard and its outside rules.
	owners=$(git config --file "$policy" --name-only --get-regexp '^guard\..+\.owner$') || owners=''
	while IFS= read -r key; do
		[ -n "$key" ] || continue
		section=${key%.owner}
		load_workspace
		if "$@"; then
			blocked_names=$(setting blockedName) || exit 1
			blocked_emails=$(setting blockedEmail) || exit 1
			return 0
		fi
	done <<EOF
$owners
guard.owner
EOF
	git config --file "$policy" --get-regexp '^guard\.outsideblocked(name|email)$' >/dev/null || return 1
	blocked_names=$(setting outsideBlockedName) || exit 1
	blocked_emails=$(setting outsideBlockedEmail) || exit 1
}

normalize_path() {
	if command -v cygpath >/dev/null; then
		# Git for Windows can supply C:/..., C:\..., /c/... or file:///C:/...
		case "$1" in
			/[A-Za-z]:/*) set -- "${1#/}" ;;
		esac
		path=$(cygpath -au -- "$1") || return 1
		path=$(realpath -m -- "$path") || return 1
		# Compare long native paths even when MSYS maps the same directory to /tmp.
		path=$(cygpath -alm -- "$path") || return 1
		printf '%s' "$path" | tr '[:upper:]' '[:lower:]'
	else
		[ -d "$1" ] && (CDPATH='' && cd -P -- "$1" && pwd -P)
	fi
}

load_workspace() {
	owner=$(setting owner) || exit 1
	directories=$(git config --file "$policy" --path --get-all "$section.directory") || exit 1
	roots=''
	while IFS= read -r directory; do
		case "$directory" in
			/*|[A-Za-z]:[\\/]*) ;;
			*) echo "$section.directory must be an absolute path or start with ~/" >&2; exit 1 ;;
		esac
		# A configured workspace may not have been created yet.
		[ -d "$directory" ] || continue
		root=$(normalize_path "$directory") || exit 1
		roots="${roots:+$roots
}$root"
	done <<EOF
$directories
EOF
}

protected_url() {
	[ -n "$1" ] || return 1
	case "$1" in
		https://*|http://*|ssh://*|git@*:*)
			remote=${1#*://}
			remote=${remote#*@}
			remote=$(printf '%s' "$remote" | tr '[:upper:]' '[:lower:]')
			case "$remote" in
				github.com/"$owner"/*|github.com:"$owner"/*|github.com:*/"$owner"/*|github.com-*/"$owner"/*|github.com-*:"$owner"/*)
					return 0 ;;
				*) return 1 ;;
			esac ;;
		file://localhost/*) path=${1#file://localhost} ;;
		file:///*) path=${1#file://} ;;
		[A-Za-z]:[\\/]*) path=$1 ;;
		*:*) return 1 ;;
		*) path=$1 ;;
	esac
	case "$path" in
		\~/*) path=$HOME/${path#??} ;;
	esac
	[ -n "$roots" ] || return 1
	path=$(normalize_path "$path") || return 1
	while IFS= read -r root; do
		case "$path" in
			"$root"|"$root"/*) return 0 ;;
		esac
	done <<EOF
$roots
EOF
	return 1
}
