# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""
Tests for the pure functions of scripts/update_agent_skills.py.

  uv run --no-python-downloads --script tests/update_agent_skills.py

No network: list_files is replaced where check_entry needs it.
"""

import contextlib
import functools
import importlib.util
import io
import os
import subprocess
import sys
import tarfile
import tempfile
import tomllib
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "scripts" / "update_agent_skills.py"
sys.path.insert(0, str(ROOT / "scripts"))

spec = importlib.util.spec_from_file_location("update_agent_skills", SCRIPT)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

text = (Path(__file__).resolve().parent / "fixtures" / "agent-skills.toml").read_text(encoding="utf-8")
entries = tomllib.loads(text)["agent_skills"]
A, B, D, H = "a" * 40, "b" * 40, "d" * 40, "h" * 40

failures: list[str] = []
checks = 0


def check(label: str, actual: object, expected: object) -> None:
    global checks
    checks += 1
    if actual != expected:
        failures.append(f"{label}\n      expected: {expected!r}\n      actual:   {actual!r}")


def blocks(s: str) -> list[str]:
    return s.split(module.BLOCK_HEADER)


# Both entries of a shared repo are bumped; the other blocks stay byte-identical.
result = module.apply_updates(text, [{"label": "o/shared", "new": D, "targets": [(0, A), (1, A)]}])
before, after = blocks(text), blocks(result)
check("apply: shared blocks bumped", [f'rev = "{D}"' in b for b in after[1:3]], [True, True])
check("apply: other blocks unchanged", [after[0], *after[3:]], [before[0], *before[3:]])

# CRLF line endings survive the rewrite.
crlf = text.replace("\n", "\r\n")
result = module.apply_updates(crlf, [{"label": "o/solo", "new": D, "targets": [(2, B)]}])
check("apply crlf: rewritten line", f'rev = "{D}"\r\n' in result, True)
check("apply crlf: line endings kept", result.count("\r\n"), crlf.count("\r\n"))

# A rev that is not in the block exits instead of writing a partial file.
try:
    module.apply_updates(text, [{"label": "x", "new": D, "targets": [(2, "f" * 40)]}])
    check("apply: unknown rev exits", None, "SystemExit")
except SystemExit as e:
    check("apply: unknown rev exits", str(e.code), "Could not find the rev line for x")

# A MISSING entry is left out of its repo's targets and reported in a warning.
outdated = {
    "index": 0,
    "label": "o/shared (one)",
    "repo": "o/shared",
    "old": A,
    "new": D,
    "changes": [("modified", "skills/one/SKILL.md")],
}
missing = {"index": 1, "label": "o/shared (two)", "repo": "o/shared", "missing": True}
groups = module.group_by_repo([dict(outdated)], entries, [missing])
check("group with missing: one group", len(groups), 1)
check("group with missing: targets", groups[0]["targets"], [(0, A)])
check("group with missing: warning", "o/shared (two)" in groups[0].get("warning", ""), True)
check("group with missing: label", groups[0]["label"], "o/shared (one)")
groups = module.group_by_repo([dict(outdated)], entries)
check("group: targets", groups[0]["targets"], [(0, A), (1, A)])
check("group: no warning", "warning" in groups[0], False)
check("group: label", groups[0]["label"], "o/shared (one, two)")


def message(*repos: str) -> str:
    return module.commit_message([{"repo": r} for r in repos])


check("commit message: one", message("o/solo"), "chore(agents): bump solo skill rev")
check("commit message: skills repo", message("o/skills"), "chore(agents): bump o skill rev")
check(
    "commit message: three",
    message("o/solo", "o/shared", "o/skills"),
    "chore(agents): bump solo, shared and o skill revs",
)

# check_entry flags an entry whose skill directory is gone at HEAD.
list_files = module.list_files
module.list_files = lambda repo, ref, path: {} if ref == H else {"skills/one/SKILL.md": "sha"}
try:
    line, update = module.check_entry(0, entries[0], H)
finally:
    module.list_files = list_files
check("check_entry missing: line", line.startswith("  MISSING"), True)
check(
    "check_entry missing: update",
    update,
    {"index": 0, "label": "o/shared (one)", "repo": "o/shared", "missing": True},
)


def write_archive(content: bytes, url: str, target: Path) -> None:
    body = b"Old\nContext\nEnglish\n" if A in url else content
    with tarfile.open(target, mode="w:gz") as output:
        member = tarfile.TarInfo("demo-rev/skills/demo/SKILL.md")
        member.size = len(body)
        output.addfile(member, io.BytesIO(body))


def invoke(*args: str, error: str | None = None) -> str:
    with (
        patch.object(sys, "argv", ["update_agent_skills.py", *args]),
        contextlib.redirect_stdout(io.TextIOWrapper(io.BytesIO(), encoding="utf-8")) as output,
        contextlib.redirect_stderr(io.StringIO()),
    ):
        try:
            module.main()
        except SystemExit as exc:
            if error is None:
                raise
            check(f"error: {error}", error in str(exc), True)
        else:
            check("no unexpected success", error, None)
        output.flush()
        return output.buffer.getvalue().decode()


# Candidate archives are patched with real git apply before main mutates the pin.
with tempfile.TemporaryDirectory(prefix="skill-update-preflight-") as temporary:
    directory = Path(temporary)
    data_file = directory / "agent-skills.toml"
    initial = (
        '[[agent_skills]]\nrepo = "owner/demo"\n'
        f'rev = "{A}"\nprefix = "skills"\nnames = ["demo"]\nagents = ["agents"]\n'
    ).encode()
    local_patch = directory / "demo.patch"
    local_patch.write_bytes(b"--- a/SKILL.md\n+++ b/SKILL.md\n@@ -2,2 +2,2 @@\n Context\n-English\n+Japanese\n")
    candidate = {
        "repo": "owner/demo",
        "label": "owner/demo (demo)",
        "old": A,
        "new": B,
        "targets": [(0, A)],
        "changes": [("modified", "skills/demo/SKILL.md")],
    }
    data_file.write_bytes(initial)
    with (
        patch.object(module, "DATA_FILE", data_file),
        patch.object(module, "find_updates", return_value=[candidate]) as find,
        patch.object(module, "patch_path", return_value=local_patch),
        patch.object(module, "git", side_effect=AssertionError("No Git writes before approval")),
    ):
        with patch.object(module, "download", side_effect=AssertionError("No staging in check mode")):
            invoke("--check", error="1")
            invoke("--yes", error="2")
        with patch.object(module, "download", side_effect=functools.partial(write_archive, b"New\nContext\nEnglish\n")):
            preview = invoke()
            check("review includes patched context", "    -Old\n    +New\n     Context\n     Japanese" in preview, True)
            token = preview.split("Review ID: ")[1].strip()
            check("preview leaves pins unchanged", data_file.read_bytes(), initial)
            find.return_value = []
            invoke("--reviewed", token, error="no longer available")
            find.return_value = [dict(candidate, new=D)]
            invoke("--reviewed", token, error="changed since review")
            find.return_value = [candidate]
            invoke("--reviewed", token, "other/demo@" + D.ljust(64, "d"), error="no longer available")
        with patch.object(
            module, "download", side_effect=functools.partial(write_archive, b"Changed\nContext\nEnglish\n")
        ):
            invoke("--reviewed", token, error="changed since review")
        with patch.object(module, "download", side_effect=functools.partial(write_archive, b"Conflict\n")):
            invoke("--reviewed", token, error="no longer available")
        check("failed reviews leave pins unchanged", data_file.read_bytes(), initial)
        with (
            patch.object(module, "download", side_effect=functools.partial(write_archive, b"New\nContext\nEnglish\n")),
            patch.object(module, "git", return_value=subprocess.CompletedProcess([], 0, stdout="")),
        ):
            invoke("--reviewed", token, "--no-commit")
            check("matching review applies", data_file.read_bytes(), initial.replace(A.encode(), B.encode()))

        repairs = directory / "repairs"
        repairs.mkdir()
        proposal = repairs / local_patch.name
        original = local_patch.read_bytes()
        adapted = original.replace(b" Context", b" Revised")
        for upstream, replacement in [
            (b"New\nRevised\nEnglish\n", adapted),
            (b"Old\nContext\nJapanese\n", b""),
        ]:
            data_file.write_bytes(initial)
            local_patch.write_bytes(original)
            with (
                patch.dict(os.environ, SKILL_REPAIR_DIR=str(repairs)),
                patch.object(module, "download", side_effect=functools.partial(write_archive, upstream)),
            ):
                conflict = invoke()
                check("conflict reports skill", "PATCH CONFLICT: demo at new revision" in conflict, True)
                check("no approval for conflicted skill", "Review ID:" in conflict, False)
                proposal.write_bytes(replacement)
                preview = invoke()
                reviewed = preview.split("Review ID: ")[1].strip()
                check("preview keeps original patch", local_patch.read_bytes(), original)
                if replacement:
                    check("review compares customized versions", "+Revised\n     Japanese" in preview, True)
                    proposal.write_bytes(b"")
                    invoke("--reviewed", reviewed, error="changed since review")
                    proposal.write_bytes(replacement)
                else:
                    check("upstream absorbed customization", "Remove demo.patch" in preview, True)
                with patch.object(
                    module, "git", return_value=subprocess.CompletedProcess([], 0, stdout=" M demo.patch")
                ):
                    invoke("--reviewed", reviewed, error="uncommitted")
                check("dirty patch preserved", local_patch.read_bytes(), original)
                check("dirty patch prevents bump", data_file.read_bytes(), initial)
                with patch.object(module, "git", return_value=subprocess.CompletedProcess([], 0, stdout="")) as git:
                    invoke("--reviewed", reviewed)
                    check("commit includes patch and pin", git.call_args.args[-2:], (data_file.name, str(local_patch)))
                check("repair bumps pin", data_file.read_bytes(), initial.replace(A.encode(), B.encode()))
                check(
                    "approved patch installed",
                    local_patch.read_bytes() if local_patch.exists() else None,
                    replacement or None,
                )
                proposal.unlink()

    def mixed_archive(url: str, target: Path) -> None:
        old = A in url
        with tarfile.open(target, "w:gz") as output:
            for name in ("demo", "sibling", "other"):
                body = b"Old\nContext\nEnglish\n" if old else f"New {name}\n".encode()
                member = tarfile.TarInfo(f"repo/skills/{name}/SKILL.md")
                member.size = len(body)
                output.addfile(member, io.BytesIO(body))

    local_patch.write_bytes(original)
    other = initial.replace(b"demo", b"other")
    with (
        patch.object(module, "DATA_FILE", data_file),
        patch.object(module, "patch_path", side_effect=lambda name: directory / f"{name}.patch"),
        patch.object(module, "download", side_effect=mixed_archive),
        patch.object(module, "git", return_value=subprocess.CompletedProcess([], 0, stdout="")),
        patch.object(
            module,
            "find_updates",
            return_value=[candidate, dict(candidate, repo="owner/other", label="other", targets=[(1, A)])],
        ),
    ):
        for shared in (False, True):
            first = initial.replace(b'["demo"]', b'["demo", "sibling"]') if shared else initial
            data_file.write_bytes(first + other)
            preview = invoke()
            ids = [line.split(": ")[1] for line in preview.splitlines() if line.startswith("Review ID: ")]
            check("only reviewable repositories offered", len(ids), 2 if shared else 1)
            check("broken skill excluded from diff", "+New demo" in preview, False)
            check("sibling diff included", "+New sibling" in preview, shared)
            invoke("--reviewed", *ids, "--no-commit")
            pinned, unrelated = tomllib.loads(data_file.read_text())["agent_skills"]
            check("unrelated repo advances", unrelated["rev"], B)
            check("failed skill keeps rev", module.skill_rev(pinned, "demo"), A)
            if shared:
                check("sibling advances", module.skill_rev(pinned, "sibling"), B)
                with patch.object(
                    module, "list_files", side_effect=lambda repo, rev, path: {"skills/demo/SKILL.md": rev}
                ):
                    _, retry = module.check_entry(0, pinned, B)
                check("retry held skill at same HEAD", retry["changes"], [("modified", "skills/demo/SKILL.md")])
                restored = module.apply_updates(data_file.read_text(), [dict(candidate, targets=[(0, B)], held={})])
                check("successful retry clears hold", "patch_revs" in restored, False)

print(f"{checks - len(failures)}/{checks} passed")
for failure in failures:
    print(f"  x {failure}", file=sys.stderr)
if failures:
    sys.exit(1)
