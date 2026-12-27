#!/usr/bin/env bash
# After a git push, a reply on a pull request or opening one, watch GitHub in the background and wake Claude with the result.
#
# PostToolUse on Bash, registered twice:
#   `notice`: synchronous. Tells Claude a watch is running, so it does not poll GitHub itself.
#   no argument (asyncRewake): after `git push`, poll the pushed commit's check runs and commit statuses, and wake Claude as soon as one fails, or once all pass. After a review-thread reply, a PR comment, a review request, `gh pr create` or `gh pr ready`, poll the PRs for comments and reviews by others. CodeRabbit counts as another reviewer: its comments, and its check run finishing, wake Claude after a PR action. After a push to a ready PR in a repository that uses CodeRabbit, CI also waits for CodeRabbit's check run, and its new comments, or the reason it did not review, are added to the CI result. Exit 2 with a summary on stderr to wake Claude. A newer watch of the same branch or PR ends the older one.
# WATCH_GITHUB_DRY_RUN=1 prints the detected watch instead of running it.

CI_TIMEOUT=${WATCH_GITHUB_CI_TIMEOUT:-3600}
CI_APPEAR=${WATCH_GITHUB_CI_APPEAR:-180}
CI_INTERVAL=${WATCH_GITHUB_CI_INTERVAL:-20}
CODERABBIT_APPEAR=${WATCH_GITHUB_CODERABBIT_APPEAR:-300}
REVIEW_TIMEOUT=${WATCH_GITHUB_REVIEW_TIMEOUT:-14400}
REVIEW_INTERVAL=${WATCH_GITHUB_REVIEW_INTERVAL:-60}
REVIEW_SETTLE=${WATCH_GITHUB_REVIEW_SETTLE:-120}

INPUT=$(cat)
[[ "$(jq -r '.tool_name // ""' <<<"$INPUT")" == "Bash" ]] || exit 0
# A background command has not finished when PostToolUse fires.
[[ "$(jq -r '.tool_input.run_in_background // false' <<<"$INPUT")" == "true" ]] && exit 0
COMMAND=$(jq -r '.tool_input.command // ""' <<<"$INPUT")
CWD=$(jq -r '.cwd // ""' <<<"$INPUT")
SESSION=$(jq -r '.session_id // ""' <<<"$INPUT")
OUTPUT=$(jq -r '.tool_response | if type == "object" then [.stdout, .stderr] else [.] end | map(select(type == "string")) | join("\n")' <<<"$INPUT" 2>/dev/null)
[[ -n "$CWD" ]] || CWD=$PWD

NL=$'\n'
SQ="'"
DQ='"'
RE_CD="(^|[;&|(${NL}])[[:space:]]*cd[[:space:]]+(${DQ}[^${DQ}]*${DQ}|${SQ}[^${SQ}]*${SQ}|[^[:space:];&|)]+)[[:space:]]*(&&|;)"
# Words that can precede a command without changing it: shell keywords, wrappers and variable assignments.
RE_LEAD="^[[:space:]]*(do|then|else|elif|if|while|until|time|!|\{|command|env|rtk([[:space:]]+proxy)?|[A-Za-z_][A-Za-z0-9_]*=(${DQ}[^${DQ}]*${DQ}|${SQ}[^${SQ}]*${SQ}|[^[:space:]]*))([[:space:]]+|$)"
RE_PUSH="^git([[:space:]]+-C[[:space:]]+([^[:space:]]+))?[[:space:]]+push([[:space:]].*)?$"
RE_REPLY="^gh[[:space:]]+api[[:space:]].*pulls/([0-9]+)/comments/[0-9]+/replies"
RE_API="^gh[[:space:]]+api[[:space:]]"
RE_API_PATH="(issues|pulls)/([0-9]+)/(comments|requested_reviewers)([[:space:]?${SQ}${DQ}]|$)"
RE_PR_CMD="^gh[[:space:]]+pr[[:space:]]+(comment|edit|create|ready)([[:space:]].*)?$"
RE_PR_URL="github\.com/([^/[:space:]]+/[^/[:space:]]+)/pull/([0-9]+)"
RE_ARROW='([^[:space:]]+)[[:space:]]+->[[:space:]]+([^[:space:]]+)'

# Absolute paths include Windows drive paths such as C:\x or C:/x.
absolute() { [[ "$1" == /* || "$1" =~ ^[A-Za-z]:[\\/] ]]; }

KIND=""
DIR=$CWD
PUSH_ARGS=""
# Pull requests to watch, as "<owner/repo> <number>" with - for a part to look up.
TARGETS=()
add_target() { TARGETS+=("${1:--} ${2:--}"); }

# The repository a command names: repos/<owner>/<repo>/ in an API path, or -R / --repo.
segment_repo() {
    if [[ "$1" =~ repos/([^/[:space:]{}]+/[^/[:space:]{}]+)/ ]]; then
        printf '%s' "${BASH_REMATCH[1]}"
    elif [[ "$1" =~ (-R|--repo)[[:space:]=]+([^[:space:]]+) ]]; then
        printf '%s' "${BASH_REMATCH[2]}"
    fi
}

# The directory of a leading `cd <dir> &&`, relative to the session's directory.
if [[ "$COMMAND" =~ $RE_CD ]]; then
    d=${BASH_REMATCH[2]}
    d=${d#["$SQ$DQ"]}
    d=${d%["$SQ$DQ"]}
    [[ "$d" == \~ || "$d" == \~/* ]] && d="$HOME${d#\~}"
    absolute "$d" || d="$CWD/$d"
    DIR=$d
fi

# Each simple command, including those inside $( ) and loops, is checked on its own; a push takes precedence over pull request actions.
while IFS= read -r seg; do
    while [[ "$seg" =~ $RE_LEAD ]]; do
        seg=${seg:${#BASH_REMATCH[0]}}
    done
    seg=${seg#"${seg%%[![:space:]]*}"}
    if [[ "$seg" =~ $RE_PUSH ]]; then
        [[ "$KIND" == ci ]] && continue
        gitdir=${BASH_REMATCH[2]}
        args=" ${BASH_REMATCH[3]} "
        if [[ ! "$args" =~ [[:space:]](-n|--dry-run|-d|--delete|--tags|--mirror)[[:space:]] && ! "$args" =~ [[:space:]]:[^[:space:]] && "$OUTPUT" != *"Everything up-to-date"* ]]; then
            KIND=ci
            PUSH_ARGS=$args
            [[ -n "$gitdir" ]] && { DIR=$gitdir; absolute "$DIR" || DIR="$CWD/$DIR"; }
        fi
    elif [[ "$seg" =~ $RE_REPLY ]]; then
        pr=${BASH_REMATCH[1]}
        add_target "$(segment_repo "$seg")" "$pr"
    elif [[ "$seg" =~ $RE_API ]]; then
        if [[ " $seg " =~ [[:space:]]graphql[[:space:]] ]]; then
            [[ "$COMMAND" =~ addPullRequestReviewThreadReply|requestReviews ]] && add_target "" ""
        elif [[ "$seg" =~ $RE_API_PATH ]]; then
            pr=${BASH_REMATCH[2]}
            # gh api sends POST once a field or body is given, unless the method says otherwise.
            if [[ " $seg " =~ [[:space:]](-[fF]|--field|--raw-field|--input) && ! "$seg" =~ (-X|--method)[[:space:]=]*(GET|get) ]]; then
                add_target "$(segment_repo "$seg")" "$pr"
            fi
        fi
    elif [[ "$seg" =~ $RE_PR_CMD ]]; then
        sub=${BASH_REMATCH[1]}
        args=${BASH_REMATCH[2]}
        case "$sub" in
            edit) [[ " $args " =~ [[:space:]]--add-reviewer[[:space:]=] ]] || continue ;;
            ready) [[ " $args " =~ [[:space:]]--undo[[:space:]] ]] && continue ;;
        esac
        repo=$(segment_repo "$seg")
        pr=""
        if [[ "$sub" != create && "$args" =~ ^[[:space:]]+([^-[:space:]][^[:space:]]*) ]]; then
            pr=${BASH_REMATCH[1]}
            if [[ "$pr" =~ $RE_PR_URL ]]; then
                repo=${BASH_REMATCH[1]}
                pr=${BASH_REMATCH[2]}
            fi
        fi
        add_target "$repo" "$pr"
    fi
done < <(printf '%s\n' "$COMMAND" | tr ';&|()`' '\n')

if [[ "$KIND" != ci && ${#TARGETS[@]} -gt 0 ]]; then
    KIND=review
    # A pull request given by a variable, or not at all, is taken from the URLs the command printed, as `gh pr create` and `gh pr comment` do.
    urls=()
    rest=$OUTPUT
    while [[ "$rest" =~ $RE_PR_URL ]]; do
        urls+=("${BASH_REMATCH[1]} ${BASH_REMATCH[2]}")
        rest=${rest#*"${BASH_REMATCH[0]}"}
    done
    found=()
    for t in "${TARGETS[@]}"; do
        pr=${t#* }
        if [[ "$pr" =~ ^[0-9]+$ ]]; then
            found+=("$t")
        elif ((${#urls[@]})); then
            found+=("${urls[@]}")
        elif [[ "$pr" == - ]]; then
            found+=("$t")
        fi
    done
    TARGETS=()
    seen=$NL
    for t in "${found[@]}"; do
        [[ "$seen" == *"$NL$t$NL"* ]] && continue
        seen+="$t$NL"
        TARGETS+=("$t")
    done
    ((${#TARGETS[@]})) || KIND=""
fi
[[ -n "$KIND" ]] || exit 0

ssh_target=()
resolve_remote() {
    local host config
    if [[ "$1" =~ ^https://github\.com/([^/[:space:]]+/[^/[:space:]]+)/?$ ]]; then
        remote_repo=${BASH_REMATCH[1]%.git}
        return 0
    elif [[ "$1" =~ ^ssh://(git@)?([a-zA-Z0-9_.-]+)(:[0-9]+)?/([^/[:space:]]+/[^/[:space:]]+)/?$ ]]; then
        host=${BASH_REMATCH[2]}
        remote_repo=${BASH_REMATCH[4]%.git}
        [[ -z "${BASH_REMATCH[3]}" ]] || ssh_target=(-p "${BASH_REMATCH[3]#:}")
    elif [[ "$1" =~ ^(git@)?([a-zA-Z0-9_.-]+):([^/[:space:]]+/[^/[:space:]]+)/?$ ]]; then
        host=${BASH_REMATCH[2]}
        remote_repo=${BASH_REMATCH[3]%.git}
    else
        return 1
    fi
    ssh_target+=("git@$host")
    config=$(ssh -G "${ssh_target[@]}" 2>/dev/null) || return 1
    grep -Eiq '^hostname (ssh\.)?github\.com$' <<<"$config"
}

push_url() {
    local name head
    local -a words
    read -ra words <<<"$1"
    set -- "${words[@]}"
    while (($#)); do
        case "$1" in
            --repo=*) name=${1#--repo=}; break ;;
            -o|--push-option|--receive-pack|--exec) shift ;;
            -*) ;;
            *) name=$1; break ;;
        esac
        shift
    done
    if [[ -z "$name" ]]; then
        head=$(git symbolic-ref --short -q HEAD)
        name=$(git config --get "branch.$head.pushRemote" ||
            git config --get remote.pushDefault ||
            git config --get "branch.$head.remote" || echo origin)
    fi
    name=${name#["$SQ$DQ"]}
    name=${name%["$SQ$DQ"]}
    git remote get-url --push -- "$name" 2>/dev/null || printf '%s\n' "$name"
}

cd "$DIR" 2>/dev/null || exit 0
if [[ "$KIND" == ci ]]; then
    if [[ "$OUTPUT" =~ (^|$'\n')To[[:space:]]+([^[:space:]]+) ]]; then
        remote=${BASH_REMATCH[2]}
    else
        remote=$(push_url "$PUSH_ARGS")
    fi
    resolve_remote "$remote" || exit 0
    REPO=$remote_repo
fi

if [[ -n "$WATCH_GITHUB_DRY_RUN" ]]; then
    if [[ "$KIND" == ci ]]; then
        echo "ci $DIR"
    else
        for t in "${TARGETS[@]}"; do
            echo "review ${t#* } ${t%% *} $DIR"
        done
    fi
    exit 0
fi

if [[ "$1" == notice ]]; then
    # systemMessage is shown to the user; additionalContext goes to the model.
    if [[ "$KIND" == ci ]]; then
        MSG="A background hook is now watching CI for this push and will wake you with the result. Do not poll CI yourself (gh pr checks --watch, gh run watch, sleep loops); continue other work or end the turn."
        SHOWN="watch-github: watching CI for this push in the background"
    else
        prs=""
        for t in "${TARGETS[@]}"; do
            [[ "${t#* }" =~ ^[0-9]+$ ]] && prs+="${prs:+, }#${t#* }"
        done
        what="the pull request"
        ((${#TARGETS[@]} > 1)) && what="the pull requests"
        MSG="A background hook is now watching $what for replies and reviews from others (up to $((REVIEW_TIMEOUT / 3600))h) and will wake you when they arrive. Do not poll for them yourself; continue other work or end the turn."
        SHOWN="watch-github: watching $what${prs:+ $prs} for replies and reviews in the background (up to $((REVIEW_TIMEOUT / 3600))h)"
    fi
    jq -cn --arg m "$MSG" --arg s "$SHOWN" '{systemMessage: $s, hookSpecificOutput: {hookEventName: "PostToolUse", additionalContext: $m}}'
    exit 0
fi

# Only the newest watch per session and branch or PR keeps running.
STATE_DIR="${TMPDIR:-/tmp}/claude-watch-github"
mkdir -p "$STATE_DIR"
TOKEN="$$-$RANDOM"
# Prints the state file of the claimed watch.
claim() {
    local file
    file="$STATE_DIR/$(printf '%s' "$SESSION $1" | cksum | cut -d' ' -f1)"
    echo "$TOKEN" >"$file"
    printf '%s' "$file"
}
current() { [[ "$(cat "$1" 2>/dev/null)" == "$TOKEN" ]]; }
wake() {
    printf '%s\n' "$1" >&2
    exit 2
}

# Use Git's identity without executing a repository-supplied shell command.
git_identity() {
    local cmd
    local -a words
    cmd=${GIT_SSH_COMMAND-$(git config --get core.sshCommand)}
    [[ -n "$cmd" ]] || return 0
    [[ "$cmd" != *$'\n'* ]] || return 1
    read -ra words <<<"$cmd"
    [[ "${words[0]##*/}" == ssh ]] || return 1
    set -- "${words[@]:1}"
    while (($#)); do
        case "$1" in
            -i) [[ -n "$2" ]] || return 1 ;;
            -o) [[ "$2" =~ ^(IdentitiesOnly=(yes|no)|IdentityFile=.+)$ ]] || return 1 ;;
            *) return 1 ;;
        esac
        identity+=("$1" "$2")
        shift 2
    done
}

# GitHub identifies the authenticated user in its greeting and exits 1 (no shell).
select_account() {
    local greeting account
    local -a identity=()
    [[ -z "$GH_TOKEN" && -z "$GITHUB_TOKEN" && ${#ssh_target[@]} -gt 0 ]] || return 0
    git_identity || wake "[watch-github] Unsupported Git SSH command for $remote_repo."
    greeting=$(ssh -T -o BatchMode=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=yes \
        -o ClearAllForwardings=yes -o RemoteCommand=none "${identity[@]}" "${ssh_target[@]}" </dev/null 2>&1)
    [[ "$greeting" =~ (^|$'\n')Hi[[:space:]]([a-zA-Z0-9_-]+)! ]] ||
        wake "[watch-github] Cannot identify the GitHub account via SSH for $remote_repo."
    account=${BASH_REMATCH[2]}
    watch_token=$(command gh auth token --hostname github.com --user "$account" 2>/dev/null) ||
        wake "[watch-github] Cannot read GitHub credentials for $account."
    gh() { GH_HOST=github.com GH_TOKEN="$watch_token" command gh "$@"; }
}

watch_ci() {
    local src="" dst="" sha branch checks total pending failed lines stable=0 state_file cr_expected="" cr_since=0
    if [[ "$OUTPUT" =~ $RE_ARROW ]]; then
        src=${BASH_REMATCH[1]}
        dst=${BASH_REMATCH[2]#refs/heads/}
    fi
    sha=$(git rev-parse -q --verify "${src:-HEAD}^{commit}" 2>/dev/null || git rev-parse HEAD 2>/dev/null) || exit 0
    branch=${dst:-$(git rev-parse --abbrev-ref HEAD 2>/dev/null)}
    select_account
    state_file=$(claim "ci $REPO $branch")

    local start=$SECONDS pushed
    pushed=$(date -u +%Y-%m-%dT%H:%M:%SZ)
    while :; do
        sleep "$CI_INTERVAL"
        current "$state_file" || exit 0
        checks=$(fetch_checks "$REPO" "$sha") || {
            ((SECONDS - start > CI_TIMEOUT)) && exit 0
            continue
        }
        total=$(jq length <<<"$checks")
        pending=$(jq '[.[] | select(.state == "pending")] | length' <<<"$checks")
        if ((total == 0)); then
            ((SECONDS - start > CI_APPEAR)) && wake "[watch-github] No CI checks appeared for $REPO@${sha:0:7} ($branch) within ${CI_APPEAR}s after the push."
            continue
        fi
        failed=$(jq '[.[] | select(.state == "fail")] | length' <<<"$checks")
        if ((failed > 0)); then
            lines=$(jq -r '.[] | select(.state == "fail") | "- \(.name): \(.conclusion) \(.url // "")"' <<<"$checks")
            if ((pending > 0)); then
                lines+="${NL}Still running, no longer watched:$NL$(jq -r '.[] | select(.state == "pending") | "- \(.name) \(.url // "")"' <<<"$checks")"
            fi
            wake "[watch-github] CI for $REPO@${sha:0:7} ($branch) failed: $failed of $total checks.$NL$lines${NL}Look into the failed logs (e.g. gh run view --log-failed) before reporting to the user.$(coderabbit_note "$checks" "$branch" "$pushed")"
        fi
        if ((pending > 0)); then
            stable=0
            if ((SECONDS - start > CI_TIMEOUT)); then
                lines=$(jq -r '.[] | select(.state == "pending") | "- \(.name) \(.url // "")"' <<<"$checks")
                wake "[watch-github] CI for $REPO@${sha:0:7} ($branch) is still running after ${CI_TIMEOUT}s. Pending:$NL$lines"
            fi
            continue
        fi
        # A workflow can register its checks after the first ones finish, so require one more poll with the same count.
        if ((stable != total)); then
            stable=$total
            continue
        fi
        # CodeRabbit often registers its check run a minute or two after the other checks finish.
        if coderabbit_pending "$checks" "$branch"; then
            ((cr_since)) || cr_since=$SECONDS
            ((SECONDS - cr_since < CODERABBIT_APPEAR)) && continue
        fi
        wake "[watch-github] CI for $REPO@${sha:0:7} ($branch) passed: $total checks.$(coderabbit_note "$checks" "$branch" "$pushed")"
    done
}

# Whether CodeRabbit is still to report on the push: the branch has a ready pull request, the repository has a CodeRabbit config or CodeRabbit has commented on the pull request, and no CodeRabbit check run is there yet.
# The pull request and the config are looked up once per watch, in $cr_expected of watch_ci.
coderabbit_pending() {
    local info
    jq -e 'any(.[]; .app == "coderabbitai")' <<<"$1" >/dev/null && return 1
    if [[ -z "$cr_expected" ]]; then
        cr_expected=no
        info=$(gh pr view "$2" -R "$REPO" --json number,isDraft -q '"\(.number) \(.isDraft)"' 2>/dev/null) || return 1
        [[ "${info#* }" == false ]] || return 1
        if gh api "repos/$REPO/contents/.coderabbit.yaml" --silent 2>/dev/null ||
            gh api "repos/$REPO/contents/.coderabbit.yml" --silent 2>/dev/null ||
            [[ -n "$(gh api "repos/$REPO/issues/${info%% *}/comments?per_page=100" --jq '.[] | select(.user.login == "coderabbitai[bot]") | .id' 2>/dev/null)" ]]; then
            cr_expected=yes
        fi
    fi
    [[ "$cr_expected" == yes ]]
}

# CodeRabbit reports a review of the push as a check run, but its findings are posted on the pull request.
# A run that ends without reviewing passes CI too; the reasons worth telling are a base branch it does not review, a rate limit and a paused review.
coderabbit_note() {
    local me items skipped
    skipped=$(jq -r '[.[] | select(.app == "coderabbitai" and .conclusion != "success" and ((.title // "") | test("reviews are disabled|rate limited|review paused"; "i"))) | .title][0] // empty' <<<"$1")
    if [[ -n "$skipped" ]]; then
        printf '%s' "${NL}CodeRabbit did not review this push: $skipped. Mention this to the user."
        return 0
    fi
    jq -e 'any(.[]; .app == "coderabbitai" and .conclusion == "success")' <<<"$1" >/dev/null || return 0
    PR=$(gh pr view "$2" -R "$REPO" --json number -q .number 2>/dev/null) || return 0
    me=$(gh api user --jq .login 2>/dev/null) || return 0
    items=$(fetch_activity "$me" "$3") || return 0
    if [[ -z "$items" ]]; then
        printf '%s' "${NL}CodeRabbit reviewed the push and left no new comments on $REPO#$PR."
    else
        printf '%s' "${NL}CodeRabbit reviewed the push. New activity on $REPO#$PR since the push:$NL$(head -n 20 <<<"$items")${NL}Read the threads (they may need a reply or a fix) and report to the user."
    fi
}

fetch_checks() {
    local runs statuses
    runs=$(gh api "repos/$1/commits/$2/check-runs?per_page=100" 2>/dev/null) || return 1
    statuses=$(gh api "repos/$1/commits/$2/status?per_page=100" 2>/dev/null) || return 1
    jq -n --argjson r "$runs" --argjson s "$statuses" '
        [($r.check_runs[] | {name, url: .html_url, conclusion, app: .app.slug, title: .output.title,
            state: (if .status != "completed" then "pending"
                    elif (.conclusion | IN("success", "neutral", "skipped")) then "pass"
                    else "fail" end)}),
         ($s.statuses[] | {name: .context, url: .target_url, conclusion: .state,
            state: ({"pending": "pending", "success": "pass"}[.state] // "fail")})]'
}

stop_listeners() {
    local pid
    for pid in "${listeners[@]}"; do
        kill "$pid" 2>/dev/null
        wait "$pid" 2>/dev/null
    done
    listeners=()
    exec 3>&-
}

start_listeners() {
    local dir t repo pr
    dir=$(mktemp -d "$STATE_DIR/events.XXXXXXXX") || return 1
    if ! mkfifo "$dir/events" 2>/dev/null || ! exec 3<>"$dir/events"; then
        rmdir "$dir"
        return 1
    fi
    rm "$dir/events"
    rmdir "$dir"
    trap stop_listeners EXIT
    for t in "${watched[@]}"; do
        read -r repo pr _ <<<"$t"
        (
            [[ -z "$watch_token" ]] || export GH_HOST=github.com GH_TOKEN="$watch_token"
            exec gh event listen --resource "https://github.com/$repo/pull/$pr" --follow \
                --timeout "${REVIEW_TIMEOUT}s" --jq '.type' \
                --event com.github.pull_request.review.submitted.v1 \
                --event com.github.pull_request.comment.created.v1 \
                --event com.github.pull_request.state.changed.v1 \
                --event com.github.pull_request.check_suite.status.changed.v1
        ) >&3 3>&- 2>/dev/null &
        listeners+=("$!")
    done
}

# Inline replies and events missed during reconnects need a periodic API read.
wait_for_review() {
    local pid delay remaining
    while ((${#listeners[@]})); do
        remaining=$((start + REVIEW_TIMEOUT - SECONDS))
        ((remaining > 0)) || return 0
        delay=$((next_check - SECONDS))
        ((delay <= remaining)) || delay=$remaining
        ((delay > 0)) || return 0
        ((delay <= 5)) || delay=5
        if IFS= read -r -t "$delay" -u 3 _; then
            return 0
        fi
        for pid in "${listeners[@]}"; do
            if ! kill -0 "$pid" 2>/dev/null; then
                stop_listeners
                return 0
            fi
        done
    done
    sleep "$REVIEW_INTERVAL"
}

watch_review() {
    local t repo pr info me since all seen=$NL count=0 start=$SECONDS
    local -a watched=()
    me=$(gh api user --jq .login 2>/dev/null) || exit 0
    since=$(date -u +%Y-%m-%dT%H:%M:%SZ)
    for t in "${TARGETS[@]}"; do
        repo=${t%% *}
        pr=${t#* }
        [[ "$repo" == - ]] && repo=""
        [[ "$pr" == - ]] && pr=""
        if [[ -z "$repo" || -z "$pr" ]]; then
            info=$(gh pr view ${pr:+"$pr"} ${repo:+-R "$repo"} --json number,url -q '"\(.number) \(.url)"' 2>/dev/null) || continue
            pr=${info%% *}
            [[ "${info#* }" =~ github\.com/([^/]+/[^/]+)/pull/ ]] && repo=${BASH_REMATCH[1]}
        fi
        [[ -n "$pr" && -n "$repo" && "$seen" != *"$NL$repo $pr$NL"* ]] || continue
        seen+="$repo $pr$NL"
        watched+=("$repo $pr $(claim "review $repo $pr")")
    done
    ((${#watched[@]})) || exit 0

    ((REVIEW_TIMEOUT > 0)) || return 0
    listeners=()
    local next_check=$((SECONDS + REVIEW_INTERVAL)) previous
    start_listeners
    while ((SECONDS - start < REVIEW_TIMEOUT)); do
        wait_for_review
        previous=${#watched[@]}
        collect_review || exit 0
        if ((${#listeners[@]} && previous != ${#watched[@]})); then
            stop_listeners
            start_listeners
        fi
        next_check=$((SECONDS + 300))
        [[ -n "$all" ]] || continue
        # Reviewers often answer several threads in a row; collect them before waking.
        if ((count == 0)); then
            count=1
            sleep "$REVIEW_SETTLE"
            collect_review || exit 0
            [[ -n "$all" ]] || continue
        fi
        wake "[watch-github] $all${NL}Read the threads (they may need a reply or a fix) and report to the user."
    done
}

# Sets $all of watch_review to the new activity on its watched pull requests, and drops those closed or taken over by a newer watch. Fails once none is left.
collect_review() {
    local t file items state head
    local -a active=()
    all=""
    for t in "${watched[@]}"; do
        read -r REPO PR file <<<"$t"
        current "$file" || continue
        read -r state head < <(gh api "repos/$REPO/pulls/$PR" --jq '"\(.state) \(.head.sha)"' 2>/dev/null)
        [[ "$state" == closed ]] && continue
        active+=("$t")
        items=$(fetch_activity "$me" "$since" "$head") || continue
        [[ -n "$items" ]] && all+="${all:+$NL}New activity on $REPO#$PR from others since $since:$NL$(head -n 20 <<<"$items")"
    done
    watched=("${active[@]}")
    ((${#active[@]}))
}

# Bodies lose HTML comments and HTML tags, which fill the start of CodeRabbit's. Other angle brackets, such as List<String>, stay.
# shellcheck disable=SC2016 # jq variables, not shell ones
ACTIVITY_JQ='def text: (. // "") | gsub("\\s+"; " ") | gsub("<!--.*?-->"; "") | gsub("</?(a|b|br|code|dd|details|div|dl|dt|em|h[1-6]|hr|i|img|li|ol|p|picture|pre|source|strong|sub|summary|sup|table|tbody|td|th|thead|tr|ul)\\b[^>]*>"; " "; "i") | gsub("\\s+"; " ") | ltrimstr(" ") | .[0:300];
def others: select(.user.login != $me);'

# Comments and reviews by others than $1 since $2, plus CodeRabbit's check run on head $3 finishing a review or hitting its rate limit.
# Bots' PR comments are left out, except CodeRabbit's replies. Its acknowledgement of a review command, and the summary comment a first review creates, are posted before the review.
# shellcheck disable=SC2016
fetch_activity() {
    local rc ic rv cr
    rc=$(gh api --paginate "repos/$REPO/pulls/$PR/comments?since=$2&per_page=100" 2>/dev/null) || return 1
    ic=$(gh api --paginate "repos/$REPO/issues/$PR/comments?since=$2&per_page=100" 2>/dev/null) || return 1
    rv=$(gh api --paginate "repos/$REPO/pulls/$PR/reviews?per_page=100" 2>/dev/null) || return 1
    if [[ -n "$3" ]]; then
        cr=$(gh api "repos/$REPO/commits/$3/check-runs?check_name=CodeRabbit" 2>/dev/null) || return 1
    fi
    {
        jq -r --arg me "$1" --arg since "$2" "$ACTIVITY_JQ"'.[] | others | select(.created_at > $since)
            | "- review comment by \(.user.login) on \(.path):\(.line // .original_line // ""): \(.body | text) \(.html_url)"' <<<"$rc"
        jq -r --arg me "$1" --arg since "$2" "$ACTIVITY_JQ"'.[] | others | select(.created_at > $since)
            | select(.user.type != "Bot" or (.user.login == "coderabbitai[bot]" and (.body | test("CodeRabbit review command invocation|summarize by coderabbit\\.ai") | not)))
            | "- comment by \(.user.login): \(.body | text) \(.html_url)"' <<<"$ic"
        jq -r --arg me "$1" --arg since "$2" "$ACTIVITY_JQ"'.[] | others | select(.submitted_at != null and .submitted_at > $since)
            | "- review (\(.state)) by \(.user.login): \(.body | text) \(.html_url)"' <<<"$rv"
        [[ -z "$cr" ]] || jq -r --arg since "$2" '.check_runs[]
            | select(.app.slug == "coderabbitai" and .status == "completed" and .completed_at > $since)
            | select(.conclusion == "success" or ((.output.title // "") | test("rate limited"; "i")))
            | "- CodeRabbit check \(.conclusion): \(.output.title // "") \(.html_url)"' <<<"$cr"
    } 2>/dev/null
}

if [[ "$KIND" == ci ]]; then
    watch_ci
else
    origin=$(git remote get-url origin 2>/dev/null)
    if resolve_remote "$origin"; then
        same=1
        for t in "${TARGETS[@]}"; do
            [[ "${t%% *}" == - || "${t%% *}" == "$remote_repo" ]] || same=0
        done
        ((same)) && select_account
    fi
    watch_review
fi
exit 0
