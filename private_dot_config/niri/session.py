"""Restore the previous Niri session, then checkpoint settled layout changes."""

import json
import os
import select
import socket
import time
from collections import Counter, defaultdict, deque
from pathlib import Path

SOCKET = Path(os.environ["NIRI_SOCKET"])
STATE = Path(os.environ.get("XDG_STATE_HOME", Path.home() / ".local/state")) / "niri/session.json"
VIVALDI = Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config")) / "vivaldi"


def request(message):
    with socket.socket(socket.AF_UNIX) as client:
        client.connect(str(SOCKET))
        client.sendall(json.dumps(message).encode() + b"\n")
        with client.makefile("rb") as stream:
            reply = json.loads(stream.readline())
    if "Err" in reply:
        raise RuntimeError(reply["Err"])
    return reply["Ok"]


def query(name):
    return request(name)[name]


def action(verb, **args):
    request({"Action": {verb: args}})


def app_id(window):
    app = (window["app_id"] or "").lower()
    return "vivaldi" if app == "vivaldi-stable" else app


def snapshot():
    outputs = query("Outputs")
    spaces = query("Workspaces")
    windows = sorted(query("Windows"), key=lambda w: w["id"])
    if not spaces or not all(s["output"] in outputs and outputs[s["output"]]["logical"] for s in spaces):
        return None
    by_id = {s["id"]: s for s in spaces}
    panels = {layer["output"] for layer in query("Layers") if layer["layer"] == "Top"}
    saved = []
    for w in windows:
        space = by_id.get(w["workspace_id"])
        if not space:
            return None  # IPC snapshots can straddle a workspace change.
        if not app_id(w):
            continue
        screen = outputs[space["output"]]["logical"]
        layout = w["layout"]
        width, height = layout["tile_size"]
        # Niri IPC reports geometry, but not the maximize/fullscreen flags.
        maximized = not w["is_floating"] and abs(width - screen["width"]) < 1
        saved.append(
            {
                "app": app_id(w),
                "workspace": space["id"],
                "active": space["active_window_id"] == w["id"],
                "tile": layout["pos_in_scrolling_layout"],
                "size": layout["window_size"],
                "position": layout["tile_pos_in_workspace_view"] if w["is_floating"] else None,
                "maximized": maximized,
                "fullscreen": maximized and space["output"] in panels and abs(height - screen["height"]) < 1,
            }
        )
    return {
        "session": SOCKET.stat().st_ctime_ns,
        "workspaces": [
            {k: s[k] for k in ("id", "output", "idx", "name", "is_active", "is_focused")}
            for s in sorted(spaces, key=lambda s: (s["output"], s["idx"]))
        ],
        "windows": saved,
    }


def launchers():
    # Resolve IDs against installed menu entries. Never replay a process command line.
    roots = [Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local/share"))]
    roots.extend(Path(p) for p in os.environ.get("XDG_DATA_DIRS", "/usr/local/share:/usr/share").split(":") if p)
    apps = {}
    for root in roots:
        for entry in (root / "applications").glob("*.desktop"):
            fields = {}
            for line in entry.read_text(errors="replace").splitlines():
                if line.startswith("[") and line != "[Desktop Entry]":
                    break
                key, _, value = line.partition("=")
                if key in ("StartupWMClass", "Type", "Hidden", "NoDisplay"):
                    fields[key] = value
            if fields.get("Type") != "Application" or "true" in (fields.get("Hidden"), fields.get("NoDisplay")):
                continue
            command = ["gio", "launch", str(entry)]
            apps.setdefault(entry.stem.lower(), command)
            if fields.get("StartupWMClass"):
                apps.setdefault(fields["StartupWMClass"].lower(), command)
    apps["wdisplays"] = ["wdisplays"]
    apps["com.mitchellh.ghostty"] = ["ghostty", "--gtk-single-instance=true"]
    return apps


def launch_vivaldi():
    state = VIVALDI / "Local State"
    profile = json.loads(state.read_text()).get("profile", {}) if state.exists() else {}
    dirs = profile.get("last_active_profiles") or [profile.get("last_used", "Default")]
    for directory in dirs:
        if directory == "Default" or (directory.startswith("Profile ") and directory[8:].isdigit()):
            action("Spawn", command=["vivaldi", "--restore-last-session", f"--profile-directory={directory}"])


def reopen(saved):
    apps = launchers()
    wanted = Counter(w["app"] for w in saved)
    for app in list(wanted):
        if app not in apps and app != "vivaldi":
            print(f"No desktop launcher for {app!r}", flush=True)
            del wanted[app]
    # Give autostart a chance to supply windows, and launch each app's windows serially.
    time.sleep(1)
    issued = Counter()
    deadline = time.monotonic() + 15
    while True:
        found = defaultdict(deque)
        for w in sorted(query("Windows"), key=lambda w: w["id"]):
            found[app_id(w)].append(w["id"])
        missing = [app for app, count in wanted.items() if len(found[app]) < count]
        if not missing or time.monotonic() >= deadline:
            break
        for app in missing:
            count = len(found[app])
            if issued[app] > count:
                continue
            if app == "vivaldi":
                if not count:
                    launch_vivaldi()
                issued[app] = wanted[app]
            else:
                action("Spawn", command=apps[app])
                issued[app] = count + 1
        time.sleep(0.15)
    groups = defaultdict(list)
    for window in saved:
        matches = found[window["app"]]
        if matches:
            groups[window["workspace"]].append((window, matches.popleft()))
    return groups


def arrange(group, workspace):
    active = None
    for win, wid in sorted(group, key=lambda pair: pair[0]["tile"] or [float("inf")]):
        action("MoveWindowToWorkspace", window_id=wid, reference={"Id": workspace}, focus=False)
        if win["active"]:
            active = wid
        width, height = win["size"]
        if win["position"] is not None:
            action("MoveWindowToFloating", id=wid)
            action("SetWindowWidth", id=wid, change={"SetFixed": width})
            action("SetWindowHeight", id=wid, change={"SetFixed": height})
            # IPC positions include the panel offset; absolute move coordinates do not.
            current = next((w for w in query("Windows") if w["id"] == wid), None)
            if current and (pos := current["layout"]["tile_pos_in_workspace_view"]):
                dx, dy = (a - b for a, b in zip(win["position"], pos, strict=True))
                action("MoveFloatingWindow", id=wid, x={"AdjustFixed": dx}, y={"AdjustFixed": dy})
        elif win["tile"]:
            col, row = win["tile"]
            action("MoveWindowToTiling", id=wid)
            action("FocusWindow", id=wid)
            action("MoveColumnToIndex", index=col + int(row > 1), focus=True)
            if row > 1:
                action("ConsumeOrExpelWindowLeft", id=wid)
            if win["fullscreen"]:
                action("SetWindowFullscreen", id=wid)
            elif win["maximized"]:
                action("SetWindowMaximizedToEdges", id=wid)
            else:
                action("SetWindowWidth", id=wid, change={"SetFixed": width})
                if row > 1:
                    action("SetWindowHeight", id=wid, change={"SetFixed": height})
    if active:
        action("FocusWindow", id=active)


def keep_used_workspaces():
    spaces = query("Workspaces")
    names = {s["name"].lower() for s in spaces if s["name"]}
    number = 1
    for space in sorted(spaces, key=lambda s: (s["output"] or "", s["idx"])):
        if space["name"] or space["active_window_id"] is None:
            continue
        while f"ws-{number}" in names:
            number += 1
        action("SetWorkspaceName", workspace={"Id": space["id"]}, name=f"ws-{number}")
        number += 1


def restore(state):
    groups = reopen(state["windows"])
    active = []
    for saved in state["workspaces"]:
        spaces = query("Workspaces")
        target = next((s for s in spaces if saved["name"] and s["name"] == saved["name"]), None)
        if not target:
            target = next((s for s in spaces if s["output"] == saved["output"] and s["idx"] == saved["idx"]), None)
        if not target:
            continue
        wid = target["id"]
        if saved["name"] and not target["name"]:
            action("FocusMonitor", output=target["output"])
            action("SetWorkspaceName", workspace={"Id": wid}, name=saved["name"])
        arrange(groups[saved["id"]], wid)
        if saved["is_active"]:
            active.append((saved["is_focused"], wid))
    for _, wid in sorted(active):
        action("FocusWorkspace", reference={"Id": wid}, skip_animation=True)


def main():
    os.umask(0o077)
    STATE.parent.mkdir(parents=True, exist_ok=True)
    previous = json.loads(STATE.read_text()) if STATE.exists() else None
    if previous and previous["session"] != SOCKET.stat().st_ctime_ns:
        restore(previous)
    # Treat events as invalidations. Coalesce animations and shutdown-time window closes.
    with socket.socket(socket.AF_UNIX) as events:
        events.connect(str(SOCKET))
        events.sendall(b'"EventStream"\n')
        partial = b""
        deadline = None
        while True:
            timeout = None if deadline is None else max(0, deadline - time.monotonic())
            if select.select([events], [], [], timeout)[0]:
                chunk = events.recv(65536)
                if not chunk:
                    return
                # Pin before the checkpoint delay: the last window may move again immediately.
                complete, _, partial = (partial + chunk).rpartition(b"\n")
                if b'"WorkspacesChanged":' in complete or b'"WorkspaceActiveWindowChanged":' in complete:
                    keep_used_workspaces()
                if deadline is None:
                    deadline = time.monotonic() + 1
                if time.monotonic() < deadline:
                    continue
            deadline = None
            current = snapshot()
            if current is not None and current != previous:
                temp = STATE.with_suffix(".tmp")
                temp.write_text(json.dumps(current) + "\n")
                temp.replace(STATE)
                previous = current


if __name__ == "__main__":
    main()
