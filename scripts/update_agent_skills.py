# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""
Bump the pinned revs in .chezmoidata/agent-skills.toml.

Print patched skill diffs for the skills-update skill to review. Only apply
explicitly selected revisions whose review IDs still match their staged diffs.

Usage:
  uv run --script scripts/update_agent_skills.py                     # print diffs and review IDs
  uv run --script scripts/update_agent_skills.py --check             # report only; exit 1 if outdated
  uv run --script scripts/update_agent_skills.py --reviewed ID ...   # apply and commit reviewed updates
"""

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tarfile
import tempfile
import tomllib
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from install_agent_skills import DEFAULT_URL, apply_patch, download, patch_path, skill_path, skill_rev, stage

DATA_FILE = Path(__file__).resolve().parent.parent / ".chezmoidata" / "agent-skills.toml"
BLOCK_HEADER = "[[agent_skills]]"


MAX_LISTED_FILES = 30


def gh(path: str) -> str | None:
    """Return the response body, or None on 404."""
    proc = subprocess.run(["gh", "api", path], capture_output=True)
    if proc.returncode != 0:
        stderr = proc.stderr.decode(errors="replace")
        if "HTTP 404" in stderr:
            return None
        sys.exit(f"gh api {path} failed:\n{stderr}")
    return proc.stdout.decode(errors="replace")


def list_files(repo: str, ref: str, path: str) -> dict[str, str]:
    """Map each file under path at ref to its blob SHA (empty if path does not exist)."""
    tree_ref = f"{ref}:{path}" if path else ref
    body = gh(f"repos/{repo}/git/trees/{tree_ref}?recursive=1")
    if body is None:
        return {}
    tree = json.loads(body)
    if tree["truncated"]:
        sys.exit(f"Tree listing of {repo}:{path} at {ref} is truncated")
    base = path + "/" if path else ""
    return {base + e["path"]: e["sha"] for e in tree["tree"] if e["type"] == "blob"}


def under(files: dict[str, str], directory: str) -> dict[str, str]:
    if not directory:
        return files
    return {path: sha for path, sha in files.items() if path.startswith(directory + "/")}


def diff_files(old: dict[str, str], new: dict[str, str]) -> list[tuple[str, str]]:
    changes = []
    for path in sorted(old.keys() | new.keys()):
        if path not in old:
            changes.append(("added", path))
        elif path not in new:
            changes.append(("removed", path))
        elif old[path] != new[path]:
            changes.append(("modified", path))
    return changes


def check_entry(index: int, entry: dict, head: str) -> tuple[str, dict | None]:
    """Return the status line for the entry and its update, if any."""
    repo, rev = entry["repo"], entry["rev"]
    label = f"{repo} ({', '.join(entry['names'])})"
    revisions = {skill_rev(entry, name) for name in entry["names"]}
    if revisions == {head}:
        return f"  up to date  {label}", None

    prefix = entry.get("prefix", "")
    files = {sha: list_files(repo, sha, prefix) for sha in revisions | {head}}
    changes, missing = [], []
    for name in entry["names"]:
        old = skill_rev(entry, name)
        if old == head:
            continue
        d = skill_path(entry, name)
        new = under(files[head], d)
        if not new:
            missing.append(d)
            continue
        changes += diff_files(under(files[old], d), new)
    if missing:
        line = f"  MISSING     {label}: not found at HEAD: {', '.join(missing)} (left unchanged)"
        return line, {"index": index, "label": label, "repo": repo, "missing": True}
    if not changes:
        return f"  up to date  {label} (other paths changed upstream)", None
    update = {"index": index, "label": label, "repo": repo, "old": rev, "new": head, "changes": changes}
    return f"  outdated    {label}", update


def group_by_repo(updates: list[dict], entries: list[dict], missing: list[dict] | None = None) -> list[dict]:
    """Merge the updates of one repo into a single update covering every entry of that repo that still exists at HEAD. Entries in missing keep their rev, so accepting such an update leaves the repo pinned at several revs."""
    grouped: dict[str, dict] = {}
    for update in updates:
        group = grouped.get(update["repo"])
        if group is None:
            grouped[update["repo"]] = dict(update, labels=[update["label"]])
            continue
        group["labels"].append(update["label"])
        group["changes"] += update["changes"]
    missing_labels = {m["index"]: m["label"] for m in missing or ()}
    for repo, group in grouped.items():
        indexes = [i for i, e in enumerate(entries) if e["repo"] == repo]
        group["targets"] = [(i, entries[i]["rev"]) for i in indexes if i not in missing_labels]
        skipped = [missing_labels[i] for i in indexes if i in missing_labels]
        if skipped:
            group["warning"] = (
                f"{', '.join(skipped)} missing at HEAD and kept at the current rev;"
                " accepting leaves the repo pinned at several revs (just skills-lint reports it)"
            )
        names = ", ".join(sorted({n for i, _ in group["targets"] for n in entries[i]["names"]}))
        group["label"] = f"{repo} ({names})"
    return list(grouped.values())


def find_updates(entries: list[dict]) -> list[dict]:
    with ThreadPoolExecutor(max_workers=8) as pool:
        repos = sorted({e["repo"] for e in entries})
        shas = pool.map(lambda r: json.loads(gh(f"repos/{r}/commits/HEAD"))["sha"], repos)
        heads = dict(zip(repos, shas, strict=True))
        results = list(pool.map(lambda ie: check_entry(ie[0], ie[1], heads[ie[1]["repo"]]), enumerate(entries)))

    updates, missing = [], []
    for line, update in results:
        print(line)
        if update and update.get("missing"):
            missing.append(update)
        elif update:
            updates.append(update)
    return group_by_repo(updates, entries, missing)


def show_update(update: dict) -> None:
    changes = update["changes"]
    print(f"\n== {update['label']}: {len(changes)} file(s) changed")
    print(f"   https://github.com/{update['repo']}/compare/{update['old']}...{update['new']}")
    if len(update["targets"]) > 1:
        scope = "" if update.get("warning") else "all "
        print(f"   checks {scope}{len(update['targets'])} entries of this repo together")
    if update.get("warning"):
        print(f"   WARNING: {update['warning']}")
    listed = changes[:MAX_LISTED_FILES]
    for status, path in listed:
        print(f"   {status:<9} {path!r}")
    if len(listed) < len(changes):
        print(f"   ... and {len(changes) - len(listed)} more")


def apply_updates(text: str, updates: list[dict]) -> str:
    """Keep conflicting skills at their own previous revisions when siblings advance."""
    head, *blocks = text.split(BLOCK_HEADER)
    for update in updates:
        for index, old in update["targets"]:
            block = re.sub(r"^patch_revs = \{.*\}\r?\n", "", blocks[index], flags=re.M)
            replacement = f'rev = "{update["new"]}"'
            held = update.get("held", {}).get(index)
            if held:
                newline = "\r\n" if "\r\n" in block else "\n"
                pins = ", ".join(f'{json.dumps(name)} = "{rev}"' for name, rev in held.items())
                replacement += f"{newline}patch_revs = {{ {pins} }}"
            new_block, count = re.subn(
                rf'^rev = "{old}"(?=\r?$)', lambda _, value=replacement: value, block, count=1, flags=re.M
            )
            if count != 1:
                sys.exit(f"Could not find the rev line for {update['label']}")
            blocks[index] = new_block
    return BLOCK_HEADER.join([head, *blocks])


def git(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", "-C", str(DATA_FILE.parent), *args], capture_output=True, text=True)


def commit_message(updates: list[dict]) -> str:
    # Generic repo names like "mattpocock/skills" read better as the owner.
    names = [owner if name == "skills" else name for owner, name in (u["repo"].split("/") for u in updates)]
    joined = names[0] if len(names) == 1 else f"{', '.join(names[:-1])} and {names[-1]}"
    return f"chore(agents): bump {joined} skill rev{'' if len(names) == 1 else 's'}"


def candidate_diff(update: dict, entries: list[dict], repairs: dict[Path, bytes]) -> str | None:
    held = {}
    update["held"] = held
    with tempfile.TemporaryDirectory(prefix="agent-skills-") as temporary:
        root = Path(temporary)
        for side in ("old", "new"):
            destination = root / side
            destination.mkdir()
            revisions = {}
            for index, _ in update["targets"]:
                entry = entries[index]
                for name in entry["names"]:
                    rev = skill_rev(entry, name) if side == "old" else update["new"]
                    revisions.setdefault(rev, {})[skill_path(entry, name)] = (index, name)
            for rev, skills in revisions.items():
                archive = root / "archive.tar.gz"
                download(DEFAULT_URL.format(repo=update["repo"], rev=rev), archive)
                staged = stage(archive, dict.fromkeys(skills), root)
                for path, directory in staged.items():
                    index, name = skills[path]
                    if name in held.get(index, {}):
                        continue
                    original = patch_path(name)
                    patch = original
                    if side == "new" and original in repairs:
                        patch = root / original.name
                        if repairs[original]:
                            patch.write_bytes(repairs[original])
                    if patch.is_file():
                        try:
                            apply_patch(directory, patch)
                        except ValueError as error:
                            previous = skill_rev(entries[index], name)
                            held.setdefault(index, {})[name] = previous
                            repairs.pop(original, None)
                            if side == "new":
                                (root / "old" / name).rename(root / f"held-{name}")
                            else:
                                directory.rename(root / f"held-{name}")
                            print(
                                f"PATCH CONFLICT: {name} at {side} revision {rev}; kept at {previous}: {str(error)!r}"
                            )
                            continue
                    directory.rename(destination / name)

        result = subprocess.run(
            [
                "git",
                "-c",
                "core.autocrlf=false",
                "diff",
                "--no-index",
                "--no-ext-diff",
                "--no-textconv",
                "--no-renames",
                "--text",
                "--",
                "old",
                "new",
            ],
            cwd=root,
            capture_output=True,
        )
        if result.returncode == 0 and repairs:
            return "(No installed file changes after patch repair.)"
        if result.returncode == 0 and held:
            return None
        if result.returncode != 1 or not result.stdout or b"\0" in result.stdout:
            raise ValueError(f"Missing or unreadable skill diff: {result.stderr.decode(errors='replace')}")
        return result.stdout.decode("utf-8")


def proposed_repairs(update: dict, entries: list[dict]) -> dict[Path, bytes]:
    directory = os.environ.get("SKILL_REPAIR_DIR")
    if not directory:
        return {}
    repairs = {}
    for index, _ in update["targets"]:
        for name in entries[index]["names"]:
            original = patch_path(name)
            proposal = Path(directory) / original.name
            if original.is_file() and proposal.is_file():
                repairs[original] = proposal.read_bytes()
    return repairs


def review_id(update: dict, entries: list[dict], diff: str, repairs: dict[Path, bytes]) -> str:
    targets = [entries[index] for index, _ in update["targets"]]
    digest = hashlib.sha256(json.dumps([targets, update["new"], update["held"]], sort_keys=True).encode())
    digest.update(diff.encode("utf-8"))
    for path, body in repairs.items():
        digest.update(path.name.encode())
        digest.update(hashlib.sha256(body).digest())
    return f"{update['repo']}@{digest.hexdigest()}"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="report only; exit 1 if any entry is outdated")
    mode.add_argument("--reviewed", nargs="+", metavar="ID", help="apply only these reviewed updates")
    parser.add_argument("--no-commit", action="store_true", help="leave the bumped revs uncommitted")
    args = parser.parse_args()

    sys.stdout.reconfigure(encoding="utf-8")
    # Bytes I/O keeps UTF-8 and the checked-out line endings on Windows too.
    text = DATA_FILE.read_bytes().decode("utf-8")
    entries = tomllib.loads(text)["agent_skills"]
    if text.count(BLOCK_HEADER) != len(entries):
        sys.exit(f"Expected one {BLOCK_HEADER} line per entry in {DATA_FILE}")

    requested = {}
    for token in args.reviewed or []:
        repo, _, digest = token.partition("@")
        if repo in requested or not re.fullmatch("[0-9a-f]{64}", digest):
            parser.error(f"Invalid or duplicate review ID: {token!r}")
        requested[repo] = token

    updates = find_updates(entries)
    selected = []
    accepted_repairs = {}
    for update in updates:
        repo = update["repo"]
        if args.reviewed and repo not in requested:
            continue
        show_update(update)
        if args.check:
            continue
        try:
            repairs = proposed_repairs(update, entries)
            diff = candidate_diff(update, entries, repairs)
        except (OSError, ValueError, tarfile.TarError) as error:
            sys.exit(f"Cannot stage {repo}@{update['new']}: {error}")
        if diff is None:
            continue
        token = review_id(update, entries, diff, repairs)
        if not args.reviewed:
            for path, body in repairs.items():
                print(f"   {'Replace' if body else 'Remove'} {path.name}")
            for line in diff.split("\n"):
                print("    " + line)
            print(f"Review ID: {token}")
        elif requested.pop(repo) != token:
            sys.exit(f"{repo} changed since review; review the new diff before applying")
        else:
            selected.append(update)
            accepted_repairs.update(repairs)

    if args.check and updates:
        sys.exit(1)
    if requested:
        sys.exit(f"Reviewed updates no longer available: {', '.join(requested)}")
    if not selected:
        return
    if DATA_FILE.read_bytes() != text.encode("utf-8"):
        sys.exit(f"{DATA_FILE.name} changed during review; rerun the update")
    # Committing a file that already had local edits would sweep them into the bump commit.
    paths = [DATA_FILE.name, *(str(path) for path in accepted_repairs)]
    status = git("status", "--porcelain", "--", *paths)
    if status.returncode:
        sys.exit(f"git status failed: {status.stderr}")
    dirty = bool(status.stdout.strip())
    if dirty and accepted_repairs:
        sys.exit("Cannot apply patch repairs over uncommitted pin or patch changes")
    updated = apply_updates(text, selected).encode("utf-8")
    for path, body in accepted_repairs.items():
        if body:
            path.write_bytes(body)
        else:
            path.unlink()
    DATA_FILE.write_bytes(updated)
    print(f"\nUpdated {len(selected)} entr{'y' if len(selected) == 1 else 'ies'} in {DATA_FILE.name}.")
    if args.no_commit:
        return
    if dirty:
        print(f"Not committing: {DATA_FILE.name} had uncommitted changes before the update.")
        return
    message = commit_message(selected)
    proc = git("commit", "-m", message, "--", *paths)
    if proc.returncode != 0:
        sys.exit(f"git commit failed:\n{proc.stdout}{proc.stderr}")
    print(f"Committed: {message}")


if __name__ == "__main__":
    main()
