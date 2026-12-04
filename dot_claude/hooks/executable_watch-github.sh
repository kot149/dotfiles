#!/usr/bin/env bash
# After a git push or a reply on a pull request, watch GitHub in the background and wake Claude with the result.
#
# PostToolUse on Bash, registered twice:
#   `notice`: synchronous. Tells Claude a watch is running, so it does not poll GitHub itself.
#   no argument (asyncRewake): after `git push`, poll the pushed commit's check runs and commit statuses until all finish. After a review-thread reply, a PR comment or a review request, poll the PR for comments and reviews by others. Exit 2 with a summary on stderr to wake Claude. A newer watch of the same branch or PR ends the older one.
# WATCH_GITHUB_DRY_RUN=1 prints the detected watch instead of running it.

CI_TIMEOUT=${WATCH_GITHUB_CI_TIMEOUT:-3600}
CI_APPEAR=${WATCH_GITHUB_CI_APPEAR:-180}
CI_INTERVAL=${WATCH_GITHUB_CI_INTERVAL:-20}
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
# Start of a simple command, with an optional rtk wrapper.
START="(^|[;&|(${NL}])[[:space:]]*(rtk[[:space:]]+(proxy[[:space:]]+)?)?"
SEGMENT="[^;&|${NL}]*"
RE_CD="(^|[;&|(${NL}])[[:space:]]*cd[[:space:]]+(${DQ}[^${DQ}]*${DQ}|${SQ}[^${SQ}]*${SQ}|[^[:space:];&|)]+)[[:space:]]*(&&|;)"
RE_PUSH="${START}git([[:space:]]+-C[[:space:]]+([^[:space:];&|]+))?[[:space:]]+push(([[:space:]]${SEGMENT})?)([;&|)${NL}]|$)"
RE_REPLY="${START}gh[[:space:]]+api[[:space:]]${SEGMENT}pulls/([0-9]+)/comments/[0-9]+/replies"
RE_API="${START}gh[[:space:]]+api[[:space:]]${SEGMENT}"
RE_API_PATH="(issues|pulls)/([0-9]+)/(comments|requested_reviewers)([[:space:]?${SQ}${DQ}]|$)"
RE_PR_CMD="${START}gh[[:space:]]+pr[[:space:]]+(comment|edit)(([[:space:]]${SEGMENT})?)"
RE_ARROW='([^[:space:]]+)[[:space:]]+->[[:space:]]+([^[:space:]]+)'

# Absolute paths include Windows drive paths such as C:\x or C:/x.
absolute() { [[ "$1" == /* || "$1" =~ ^[A-Za-z]:[\\/] ]]; }

KIND=""
DIR=$CWD
PR=""
REPO=""

# The directory of a leading `cd <dir> &&`, relative to the session's directory.
if [[ "$COMMAND" =~ $RE_CD ]]; then
    d=${BASH_REMATCH[2]}
    d=${d#["$SQ$DQ"]}
    d=${d%["$SQ$DQ"]}
    [[ "$d" == \~ || "$d" == \~/* ]] && d="$HOME${d#\~}"
    absolute "$d" || d="$CWD/$d"
    DIR=$d
fi

if [[ "$COMMAND" =~ $RE_PUSH ]]; then
    args=" ${BASH_REMATCH[6]} "
    [[ -n "${BASH_REMATCH[5]}" ]] && { DIR=${BASH_REMATCH[5]}; absolute "$DIR" || DIR="$CWD/$DIR"; }
    if [[ ! "$args" =~ [[:space:]](-n|--dry-run|-d|--delete|--tags|--mirror)[[:space:]] && ! "$args" =~ [[:space:]]:[^[:space:]] && "$OUTPUT" != *"Everything up-to-date"* ]] \
        && git -C "$DIR" remote -v 2>/dev/null | grep -qi github; then
        KIND=ci
    fi
elif [[ "$COMMAND" =~ $RE_REPLY ]]; then
    KIND=review
    PR=${BASH_REMATCH[4]}
elif [[ "$COMMAND" =~ $RE_API ]]; then
    seg=" ${BASH_REMATCH[0]} "
    if [[ "$seg" =~ [[:space:]]graphql[[:space:]] ]]; then
        [[ "$COMMAND" =~ addPullRequestReviewThreadReply|requestReviews ]] && KIND=review
    elif [[ "$seg" =~ $RE_API_PATH ]]; then
        PR=${BASH_REMATCH[2]}
        # gh api sends POST once a field or body is given, unless the method says otherwise.
        if [[ "$seg" =~ [[:space:]](-[fF]|--field|--raw-field|--input) && ! "$seg" =~ (-X|--method)[[:space:]=]*(GET|get) ]]; then
            KIND=review
        fi
    fi
elif [[ "$COMMAND" =~ $RE_PR_CMD ]]; then
    sub=${BASH_REMATCH[4]}
    args=${BASH_REMATCH[5]}
    if [[ "$sub" == comment || " $args " =~ [[:space:]]--add-reviewer[[:space:]=] ]]; then
        KIND=review
        if [[ "$args" =~ ^[[:space:]]+([^-[:space:]][^[:space:]]*) ]]; then
            PR=${BASH_REMATCH[1]}
            [[ "$PR" =~ /pull/([0-9]+) ]] && PR=${BASH_REMATCH[1]}
        fi
    fi
fi
[[ -n "$KIND" ]] || exit 0

if [[ "$KIND" == review ]]; then
    if [[ "$COMMAND" =~ repos/([^/[:space:]{}]+/[^/[:space:]{}]+)/ ]]; then
        REPO=${BASH_REMATCH[1]}
    elif [[ "$COMMAND" =~ (-R|--repo)[[:space:]=]+([^[:space:]]+) ]]; then
        REPO=${BASH_REMATCH[2]}
    fi
fi

if [[ -n "$WATCH_GITHUB_DRY_RUN" ]]; then
    if [[ "$KIND" == ci ]]; then
        echo "ci $DIR"
    else
        echo "review ${PR:--} ${REPO:--} $DIR"
    fi
    exit 0
fi

if [[ "$1" == notice ]]; then
    if [[ "$KIND" == ci ]]; then
        MSG="A background hook is now watching CI for this push and will wake you with the result. Do not poll CI yourself (gh pr checks --watch, gh run watch, sleep loops); continue other work or end the turn."
    else
        MSG="A background hook is now watching the pull request for replies and reviews from others (up to $((REVIEW_TIMEOUT / 3600))h) and will wake you when they arrive. Do not poll for them yourself; continue other work or end the turn."
    fi
    jq -cn --arg m "$MSG" '{hookSpecificOutput: {hookEventName: "PostToolUse", additionalContext: $m}}'
    exit 0
fi

cd "$DIR" 2>/dev/null || exit 0

# Only the newest watch per session and branch or PR keeps running.
STATE_DIR="${TMPDIR:-/tmp}/claude-watch-github"
mkdir -p "$STATE_DIR"
TOKEN="$$-$RANDOM"
claim() {
    STATE_FILE="$STATE_DIR/$(printf '%s' "$SESSION $1" | cksum | cut -d' ' -f1)"
    echo "$TOKEN" >"$STATE_FILE"
}
current() { [[ "$(cat "$STATE_FILE" 2>/dev/null)" == "$TOKEN" ]]; }
wake() {
    printf '%s\n' "$1" >&2
    exit 2
}

watch_ci() {
    local src="" dst="" sha branch checks total pending failed lines stable=0
    if [[ "$OUTPUT" =~ $RE_ARROW ]]; then
        src=${BASH_REMATCH[1]}
        dst=${BASH_REMATCH[2]#refs/heads/}
    fi
    sha=$(git rev-parse -q --verify "${src:-HEAD}^{commit}" 2>/dev/null || git rev-parse HEAD 2>/dev/null) || exit 0
    branch=${dst:-$(git rev-parse --abbrev-ref HEAD 2>/dev/null)}
    if [[ "$OUTPUT" =~ To[[:space:]]+(https://github\.com/|ssh://git@github\.com/|git@github\.com:)([^/[:space:]]+/[^/[:space:]]+) ]]; then
        REPO=${BASH_REMATCH[2]%.git}
    else
        REPO=$(gh repo view --json nameWithOwner -q .nameWithOwner 2>/dev/null) || exit 0
    fi
    claim "ci $REPO $branch"

    local start=$SECONDS
    while :; do
        sleep "$CI_INTERVAL"
        current || exit 0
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
        failed=$(jq '[.[] | select(.state == "fail")] | length' <<<"$checks")
        if ((failed == 0)); then
            wake "[watch-github] CI for $REPO@${sha:0:7} ($branch) passed: $total checks."
        fi
        lines=$(jq -r '.[] | select(.state == "fail") | "- \(.name): \(.conclusion) \(.url // "")"' <<<"$checks")
        wake "[watch-github] CI for $REPO@${sha:0:7} ($branch) failed: $failed of $total checks.$NL$lines${NL}Look into the failed logs (e.g. gh run view --log-failed) before reporting to the user."
    done
}

fetch_checks() {
    local runs statuses
    runs=$(gh api "repos/$1/commits/$2/check-runs?per_page=100" 2>/dev/null) || return 1
    statuses=$(gh api "repos/$1/commits/$2/status?per_page=100" 2>/dev/null) || return 1
    jq -n --argjson r "$runs" --argjson s "$statuses" '
        [($r.check_runs[] | {name, url: .html_url, conclusion,
            state: (if .status != "completed" then "pending"
                    elif (.conclusion | IN("success", "neutral", "skipped")) then "pass"
                    else "fail" end)}),
         ($s.statuses[] | {name: .context, url: .target_url, conclusion: .state,
            state: ({"pending": "pending", "success": "pass"}[.state] // "fail")})]'
}

watch_review() {
    local info me since items count=0 start=$SECONDS
    if [[ -z "$PR" || -z "$REPO" || ! "$PR" =~ ^[0-9]+$ ]]; then
        info=$(gh pr view ${PR:+"$PR"} ${REPO:+-R "$REPO"} --json number,url -q '"\(.number) \(.url)"' 2>/dev/null) || exit 0
        PR=${info%% *}
        [[ "${info#* }" =~ github\.com/([^/]+/[^/]+)/pull/ ]] && REPO=${BASH_REMATCH[1]}
    fi
    [[ -n "$PR" && -n "$REPO" ]] || exit 0
    me=$(gh api user --jq .login 2>/dev/null) || exit 0
    since=$(date -u +%Y-%m-%dT%H:%M:%SZ)
    claim "review $REPO $PR"

    while ((SECONDS - start < REVIEW_TIMEOUT)); do
        sleep "$REVIEW_INTERVAL"
        current || exit 0
        [[ "$(gh api "repos/$REPO/pulls/$PR" --jq .state 2>/dev/null)" == closed ]] && exit 0
        items=$(fetch_activity "$me" "$since") || continue
        [[ -n "$items" ]] || continue
        # Reviewers often answer several threads in a row; collect them before waking.
        if ((count == 0)); then
            count=1
            sleep "$REVIEW_SETTLE"
            current || exit 0
            items=$(fetch_activity "$me" "$since") || continue
        fi
        wake "[watch-github] New activity on $REPO#$PR from others since $since:$NL$(head -n 20 <<<"$items")${NL}Read the threads (they may need a reply or a fix) and report to the user."
    done
}

fetch_activity() {
    local me=$1 since=$2 sel
    sel="select(.user.login != \"$me\")"
    {
        gh api --paginate "repos/$REPO/pulls/$PR/comments?since=$since&per_page=100" \
            --jq ".[] | $sel | select(.created_at > \"$since\") | \"- review comment by \(.user.login) on \(.path):\(.line // .original_line // \"\"): \(.body | gsub(\"\\\\s+\"; \" \") | .[0:300]) \(.html_url)\"" || return 1
        gh api --paginate "repos/$REPO/issues/$PR/comments?since=$since&per_page=100" \
            --jq ".[] | $sel | select(.user.type != \"Bot\" and .created_at > \"$since\") | \"- comment by \(.user.login): \(.body | gsub(\"\\\\s+\"; \" \") | .[0:300]) \(.html_url)\"" || return 1
        gh api --paginate "repos/$REPO/pulls/$PR/reviews?per_page=100" \
            --jq ".[] | $sel | select(.submitted_at != null and .submitted_at > \"$since\") | \"- review (\(.state)) by \(.user.login): \(.body // \"\" | gsub(\"\\\\s+\"; \" \") | .[0:300]) \(.html_url)\"" || return 1
    } 2>/dev/null
}

if [[ "$KIND" == ci ]]; then
    watch_ci
else
    watch_review
fi
exit 0
