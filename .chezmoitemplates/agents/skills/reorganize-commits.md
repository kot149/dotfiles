---
name: reorganize-commits
description: Reorganize a branch's commit history into review-friendly logical units by splitting oversized commits, combining follow-ups, and separating moves and generated artifacts. Use for "reorganize commits", "split commit", "combine commits", 「コミット履歴を整理して」「このコミットを分割して」「レビューしやすい単位にまとめて」. Save a recovery ref and verify the final tree, authors, committers and signatures.
---

# reorganize-commits

Read [the complete workflow](references/workflow.md) before acting. Follow its steps in order. Reorganize only the approved range, never the final code content.

## Asking the user to choose

{{ includeTemplate "agents/skills/_shared/user-choice.md" . }}

## Prerequisites

- Work inside a Git repository with an `origin` remote. No merge, rebase or cherry-pick may be in progress.
- Agree on how to handle uncommitted changes first. Never stash automatically.
- Get explicit approval for the plan, protected branches and any already-published history. Push only on explicit request, following step 9.

## Mandatory safeguards

- Save a dedicated recovery ref before rewriting and retain it until the user explicitly requests deletion.
- Record each original author, committer and signing fingerprint. Map each new commit to its source(s); preserve authors and keep different authors separate.
- Check `git var GIT_AUTHOR_IDENT` and `git var GIT_COMMITTER_IDENT` and signing settings in the actual commit directory, including temporary clones. Stop on mismatch.
- Before accepting the result, require `TREE_MATCH`, verify every rewritten identity against the approved mapping, and verify each required signature. Report any mismatch without fixing it independently.
