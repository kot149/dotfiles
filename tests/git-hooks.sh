#!/usr/bin/env bash
set -euo pipefail

sandbox=$(mktemp -d)
trap 'cd / && rm -rf -- "$sandbox"' EXIT
if command -v cygpath >/dev/null; then
    sandbox=$(cygpath -alm "$sandbox")
fi
export HOME="$sandbox" GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL="$sandbox/.gitconfig"
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_AUTHOR_NAME GIT_AUTHOR_EMAIL GIT_COMMITTER_NAME GIT_COMMITTER_EMAIL
hooks=$HOME/.config/git/hooks
mkdir -p "$hooks" "$HOME/Work Space"
for hook in pre-commit pre-push; do
    cp "private_dot_config/git/hooks/executable_$hook" "$hooks/$hook"
    chmod +x "$hooks/$hook"
done
cp private_dot_config/git/hooks/identity-guard.sh "$hooks/"
git config --global core.hooksPath \~/.config/git/hooks
git config --global user.name Blocked
git config --global user.email other@example.test
policy=$HOME/.config/git/identity-guard.conf
git config --file "$policy" guard.owner example-org
git config --file "$policy" guard.directory \~/'Work Space'
git config --file "$policy" --add guard.directory \~/secondary
git config --file "$policy" guard.blockedName Blocked
git config --file "$policy" guard.blockedEmail blocked@example.test

expect_block() {
    local message=$1
    shift
    if "$@" >"$HOME/result" 2>&1 || ! grep -Fq "$message" "$HOME/result"; then
        cat "$HOME/result" >&2
        git config --file "$policy" --path --get-all guard.directory >&2
        if [ "$2" = -C ]; then
            git -C "$3" rev-parse --show-toplevel >&2
        else
            git rev-parse --show-toplevel >&2
        fi
        echo "Expected rejection: $* ($message)" >&2
        exit 1
    fi
}

git config --file "$policy" guard.work.owner work-org
git config --file "$policy" guard.work.directory \~/work
git config --file "$policy" guard.work.blockedName Other
git config --file "$policy" --add guard.work.blockedName Second
git config --file "$policy" guard.work.blockedEmail first@example.test
git config --file "$policy" --add guard.work.blockedEmail second@example.test
git init -q "$HOME/work/project"
git -C "$HOME/work/project" hook run pre-commit
GIT_AUTHOR_NAME=Other expect_block GIT_AUTHOR_IDENT git -C "$HOME/work/project" hook run pre-commit
GIT_AUTHOR_NAME=Second expect_block GIT_AUTHOR_IDENT git -C "$HOME/work/project" hook run pre-commit
GIT_COMMITTER_EMAIL=SECOND@example.test expect_block GIT_COMMITTER_IDENT git -C "$HOME/work/project" hook run pre-commit

remote="$HOME/Work Space/target.git"
git init -q --bare -b main "$remote"
git init -q "$HOME/Work Space/project"
expect_block GIT_AUTHOR_IDENT git -C "$HOME/Work Space/project" hook run pre-commit
git init -q "$HOME/secondary/project"
expect_block GIT_AUTHOR_IDENT git -C "$HOME/secondary/project" hook run pre-commit
git init -q "$HOME/secondary-other/project"
git -C "$HOME/secondary-other/project" hook run pre-commit
git init -q "$HOME/clone"
cd "$HOME/clone"
git remote add origin https://github.com/example-org-other/test.git
git hook run pre-commit
git remote set-url origin git@github.com-work:example-org/test.git
expect_block GIT_AUTHOR_IDENT git hook run pre-commit
if command -v cygpath >/dev/null; then
    remote=$(cygpath -am "$remote")
    git remote set-url origin "file:///$remote"
    expect_block GIT_AUTHOR_IDENT git hook run pre-commit
    git config --file "$policy" --replace-all guard.directory "$(cygpath -ads "$HOME/Work Space")"
    expect_block GIT_AUTHOR_IDENT git hook run pre-commit
    git config --file "$policy" --replace-all guard.directory "$(cygpath -aw "$HOME/Work Space")"
    git remote set-url origin "$(cygpath -aw "$remote")"
    expect_block GIT_AUTHOR_IDENT git hook run pre-commit
    git config --file "$policy" --replace-all guard.directory "$(cygpath -am "$HOME/work space")"
else
    git remote set-url origin "file://$remote"
    expect_block GIT_AUTHOR_IDENT git hook run pre-commit
fi
git remote set-url origin "$remote"
expect_block GIT_AUTHOR_IDENT git hook run pre-commit
git config user.name Allowed
git hook run pre-commit
GIT_COMMITTER_EMAIL=blocked@example.test expect_block GIT_COMMITTER_IDENT git hook run pre-commit

git fast-import --quiet <<'EOF'
commit refs/heads/main
mark :1
committer Allowed <other@example.test> 1700000000 +0000
data 4
test

commit refs/heads/bad
committer Other <blocked@example.test> 1700000001 +0000
data 4
test
from :1

commit refs/heads/second-email
committer Allowed <SECOND@example.test> 1700000002 +0000
data 4
test
from :1

EOF
git push -q origin main
git init -q --bare "$HOME/work/target.git"
git push -q "$HOME/work/target.git" main
expect_block 'pre-push: blocked identity' git push "$HOME/work/target.git" bad:main
expect_block 'pre-push: blocked identity' git push "$HOME/work/target.git" second-email:main
git remote add work git@github.com-work:work-org/test.git
GIT_AUTHOR_NAME=Second expect_block GIT_AUTHOR_IDENT git hook run pre-commit
git config --file "$policy" guard.work.commitDirectoryOnly true
GIT_AUTHOR_NAME=Second git hook run pre-commit
GIT_AUTHOR_NAME=Second expect_block GIT_AUTHOR_IDENT git -C "$HOME/work/project" hook run pre-commit
git remote remove work
expect_block 'pre-push: blocked identity' git push origin bad:main
expect_block 'pre-push: blocked identity' git push origin bad:topic

outside="$HOME/outside.git"
git init -q --bare -b main "$outside"
git remote set-url origin "$outside"
git hook run pre-commit
git config --file "$policy" guard.outsideBlockedName Allowed
git config --file "$policy" guard.outsideBlockedEmail allowed@example.test
expect_block GIT_AUTHOR_IDENT git hook run pre-commit
git config user.name Blocked
git hook run pre-commit
GIT_COMMITTER_EMAIL=allowed@example.test expect_block GIT_COMMITTER_IDENT git hook run pre-commit
git remote set-url origin git@github.com-work:example-org/test.git
GIT_AUTHOR_NAME=Allowed GIT_COMMITTER_NAME=Allowed git hook run pre-commit
expect_block 'pre-push: blocked identity' git push "$outside" main
git fast-import --quiet <<'EOF'
commit refs/heads/outside
committer Blocked <blocked@example.test> 1700000002 +0000
data 4
test

EOF
git push -q "$outside" outside:main
echo 'Git identity hooks passed'
