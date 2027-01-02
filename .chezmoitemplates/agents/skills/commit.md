---
name: commit
description: Generate commit messages and create or amend Git commits. For amend, reuse the original message without asking unless the user explicitly requests a message change. MUST be invoked for ANY request to create or amend a git commit, including short or implicit ones like "commit", "commit it", "commit this", "コミット", "コミットして", "コミットお願い", "let's commit", or any similar phrasing in English or Japanese. Also use when the user asks for a commit message or wants a message that follows the repository's existing history style. Do NOT call `git commit` directly without first running this skill. Never add co-authored-by lines unless the user explicitly requests them.
---

# Commit Message Generator

## Amending the last commit

For an amend with file changes, follow steps 1 and 2 to inspect the target changes. Stage only the intended files by explicit path if needed. For a message-only amend, skip steps 1 and 2 and staging, and use `--only` to exclude any staged changes.

- **By default, run `git commit --amend --no-edit` without asking.** Preserve the entire original message. Skip user choice, steps 3–8 and Output. Report the amended hash and subject, then stop.
- If the user explicitly supplies a replacement message, use it verbatim with `git commit --amend -m "<message>"` without asking.
- If the user explicitly asks to change the message without supplying one, review `git show HEAD` and continue from step 3. When committing the chosen message, use `git commit --amend -m` instead of `git commit -m`.

## User choice

When generating a new message, ask the user to choose one of several commit messages. That step is called **user choice** below:

1. Check whether this agent has a selection UI tool, meaning a tool whose purpose is to present labelled options and receive the user's pick (Claude Code: `AskUserQuestion`; other harnesses have their own name, and some have none).
2. **If such a tool exists, user choice means calling that tool. This is not optional and there is no discretion.** Printing the options as text instead is a failure of this skill, even when the choice feels obvious, even when only one candidate looks viable, and even when the candidates are already written into your reply.
3. Only when the agent genuinely has no such tool does user choice mean the plain-text numbered list described at the end of this document.

Never call the tool by name inline in the steps below; just do whatever user choice resolved to.

## Steps

1. Determine the commit target:
   - **If the commit target is clear from the current session** (files you edited or created this session): use those session-touched files as the target. Files not touched this session are excluded — never stage or commit them silently. If such unrelated files are already staged, unstage them with `git reset HEAD <file>`; if they are unstaged, leave them alone and mention they were left out of the commit.
   - **Otherwise**, run `git diff --cached --name-status` and `git diff --name-status` simultaneously to get the list of staged and unstaged files, then:
     - If there are staged files: use those as the commit target (ignore unstaged)
     - If there are no staged files but there are unstaged files: treat all unstaged files as the commit target (they will be staged with `git add` before committing)
     - If neither exists: present the following to the user in Japanese and stop:

       ```
       コミット対象の変更がありません。
       ```
   - A target file may contain pre-existing changes beyond what this session made (modified by the user or another session before this session). That is fine — the commit includes the full working-tree diff of the target files. Always inspect the full `git diff` output for the target files (step 2) and, when generating a message, cover the combined changes, not just the session delta.
2. Run `git diff --cached` (or `git diff` if using unstaged) on the target files to inspect the actual diff
3. Analyze the changes to understand:
   - What was changed (files, functions, logic)
   - Why it was likely changed (bug fix, feature, refactor, etc.)
4. Run `git log --oneline -20` to study the existing commit history and identify patterns:
   - Prefix style (e.g., `feat:`, `feat(scope):`, `[Feature]`, no prefix)
   - Language (English, Japanese, mixed)
   - Capitalization and punctuation conventions
   - Scope usage and format
5. Generate a commit message that **follows the existing commit history style as the top priority**
   - If the history has a consistent style, match it exactly
   - If no clear pattern exists, fall back to Conventional Commits format:
     - `feat:` for new features
     - `fix:` for bug fixes
     - `refactor:` for code restructuring without behavior change
     - `chore:` for maintenance tasks (deps, config, tooling)
     - `docs:` for documentation changes
     - `test:` for test additions or changes
     - `style:` for formatting changes
     - `perf:` for performance improvements
6. Keep the subject line under 72 characters
7. Write in imperative mood ("Add feature" not "Added feature")
8. If the request carries additional context, treat it as a hint for the commit message
9. Omit the app or repository name unless it distinguishes the target of the change, such as one app in a monorepo.

## Output

Generate **3 candidate commit messages** that vary in angle (e.g. different scope, emphasis on what vs. why, terse vs. descriptive) but all follow the repository's style. Then run user choice on them.

Do not end your turn after writing the candidates: the turn that produces them is the same turn that runs user choice. Any prose the user needs to read (notes on the diff, files left out of the commit) goes in that same turn before the tool call, since the option fields are length-limited.

With a selection UI tool, fill it in as:

- `question`: `どのコミットメッセージを使いますか？`
- `header`: `Commit msg` (short label)
- `multiSelect`: `false`
- `options`: one entry per candidate. Put the full commit message in `label` (keep under 72 chars so it fits) and a one-line rationale in `description` (e.g. "強調: 〜", "スコープ: 〜"). Recommend the strongest candidate by listing it first and appending ` (Recommended)` to its `label`.

Handling the user's answer:

- If the user picks one of the candidates: run `git commit -m "<selected label, minus the trailing ' (Recommended)' if present>"` immediately. If unstaged changes were the target, first run `git add <file1> <file2> ...` with each target file listed explicitly — never use `git add -A` or `git add .` — then commit. After committing, present the following to the user in Japanese (fill in the hash and subject):

  ```
  コミットを作成しました: <sha> <subject>
  ```

- If the user picks `Other` and supplies a custom message: use that text verbatim as the commit message and commit. After committing, present the `コミットを作成しました: <sha> <subject>` notice above to the user in Japanese.
- If the user cancels / picks nothing: abort without committing and present the following to the user in Japanese:

  ```
  キャンセルしました。コミットは作成していません。
  ```

Fallback form of user choice, for an agent that has no selection UI tool at all: present the same 3 candidates as a numbered list in plain text in Japanese, mark the recommended one, and let the user reply with a number or a message of their own. Do not commit before the user has chosen. Example (present the following to the user in Japanese):

```
コミットメッセージの候補は以下の通りです:
1. <candidate 1> (推奨)
   <rationale, e.g. 強調: 〜 / スコープ: 〜>
2. <candidate 2>
   <rationale>
3. <candidate 3>
   <rationale>

番号で選ぶか、独自のメッセージを入力してください。キャンセルする場合はその旨を伝えてください。
```

**IMPORTANT**: Do NOT add `Co-Authored-By` or any agent attribution to the commit message. The commit author must be the user only.

## Example

For changes that add a new login button:
```
feat(auth): add login button to header
```

For a bug fix in payment processing:
```
fix(payment): handle nil response from payment gateway
```
