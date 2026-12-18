#!/usr/bin/env bash
# After a git push or a reply on a pull request, watch GitHub in the background and wake Claude with the result.
#
# PostToolUse on Bash, registered twice:
#   `notice`: synchronous. Tells Claude a watch is running, so it does not poll GitHub itself.
#   no argument (asyncRewake): after `git push`, poll the pushed commit's check runs and commit statuses, and wake Claude as soon as one fails, or once all pass. After a review-thread reply, a PR comment or a review request, poll the PR for comments and reviews by others. CodeRabbit counts as another reviewer: its comments, and its check run finishing, wake Claude after a PR action, and after a push, its new comments, or the reason it did not review, are added to the CI result. Exit 2 with a summary on stderr to wake Claude. A newer watch of the same branch or PR ends the older one.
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
    if [[ ! "$args" =~ [[:space:]](-n|--dry-run|-d|--delete|--tags|--mirror)[[:space:]] && ! "$args" =~ [[:space:]]:[^[:space:]] && "$OUTPUT" != *"Everything up-to-date"* ]]; then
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
            if [[ "$PR" =~ github\.com/([^/]+/[^/]+)/pull/([0-9]+) ]]; then
                REPO=${BASH_REMATCH[1]}
                PR=${BASH_REMATCH[2]}
            fi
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
        remote=$(push_url "$args")
    fi
    resolve_remote "$remote" || exit 0
    REPO=$remote_repo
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
    # systemMessage is shown to the user; additionalContext goes to the model.
    if [[ "$KIND" == ci ]]; then
        MSG="A background hook is now watching CI for this push and will wake you with the result. Do not poll CI yourself (gh pr checks --watch, gh run watch, sleep loops); continue other work or end the turn."
        SHOWN="watch-github: watching CI for this push in the background"
    else
        MSG="A background hook is now watching the pull request for replies and reviews from others (up to $((REVIEW_TIMEOUT / 3600))h) and will wake you when they arrive. Do not poll for them yourself; continue other work or end the turn."
        SHOWN="watch-github: watching the pull request${PR:+ #$PR} for replies and reviews in the background (up to $((REVIEW_TIMEOUT / 3600))h)"
    fi
    jq -cn --arg m "$MSG" --arg s "$SHOWN" '{systemMessage: $s, hookSpecificOutput: {hookEventName: "PostToolUse", additionalContext: $m}}'
    exit 0
fi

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
    local src="" dst="" sha branch checks total pending failed lines stable=0
    if [[ "$OUTPUT" =~ $RE_ARROW ]]; then
        src=${BASH_REMATCH[1]}
        dst=${BASH_REMATCH[2]#refs/heads/}
    fi
    sha=$(git rev-parse -q --verify "${src:-HEAD}^{commit}" 2>/dev/null || git rev-parse HEAD 2>/dev/null) || exit 0
    branch=${dst:-$(git rev-parse --abbrev-ref HEAD 2>/dev/null)}
    select_account
    claim "ci $REPO $branch"

    local start=$SECONDS pushed
    pushed=$(date -u +%Y-%m-%dT%H:%M:%SZ)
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
        wake "[watch-github] CI for $REPO@${sha:0:7} ($branch) passed: $total checks.$(coderabbit_note "$checks" "$branch" "$pushed")"
    done
}

# CodeRabbit reports a review of the push as a check run, but its findings are posted on the pull request.
# A run that ends without reviewing passes CI too; the reasons worth telling are a base branch it does not review and a rate limit.
coderabbit_note() {
    local me items skipped
    skipped=$(jq -r '[.[] | select(.app == "coderabbitai" and .conclusion != "success" and ((.title // "") | test("reviews are disabled|rate limited"; "i"))) | .title][0] // empty' <<<"$1")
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

watch_review() {
    local info me since items state head count=0 start=$SECONDS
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
        read -r state head < <(gh api "repos/$REPO/pulls/$PR" --jq '"\(.state) \(.head.sha)"' 2>/dev/null)
        [[ "$state" == closed ]] && exit 0
        items=$(fetch_activity "$me" "$since" "$head") || continue
        [[ -n "$items" ]] || continue
        # Reviewers often answer several threads in a row; collect them before waking.
        if ((count == 0)); then
            count=1
            sleep "$REVIEW_SETTLE"
            current || exit 0
            items=$(fetch_activity "$me" "$since" "$head") || continue
        fi
        wake "[watch-github] New activity on $REPO#$PR from others since $since:$NL$(head -n 20 <<<"$items")${NL}Read the threads (they may need a reply or a fix) and report to the user."
    done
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
    if resolve_remote "$origin" && [[ -z "$REPO" || "$REPO" == "$remote_repo" ]]; then
        select_account
    fi
    watch_review
fi
exit 0
