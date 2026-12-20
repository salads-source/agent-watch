#!/usr/bin/env python3
"""Read local Codex lifecycle events and draw the latest turn of each agent."""
import argparse
from datetime import datetime, timedelta
import json
import os
from pathlib import Path
import re
import shutil
import sys
import time

HOME = Path(os.getenv("CODEX_HOME") or Path.home() / ".codex") / "sessions"
STATES = {"task_started": "working", "task_complete": "done", "turn_aborted": "stopped"}


def scan(cache, days):
    today = datetime.now().date()
    for i in range(days):
        folder = HOME / (today - timedelta(days=i)).strftime("%Y/%m/%d")
        for path in folder.glob("*.jsonl"):
            try:
                size = path.stat().st_size
                if path in cache and cache[path][0] == size:
                    continue
                with path.open("rb") as f:
                    meta = json.loads(f.readline())["payload"]
                    name = meta.get("agent_path")
                    parent = meta.get("parent_thread_id")
                    row = None
                    if name and parent:
                        label = re.sub(r"[^a-zA-Z0-9_./-]", "?", name.removeprefix("/root/"))
                        for line in f:
                            if not line.endswith(b"\n"):
                                break
                            event = json.loads(line)
                            if event.get("type") != "event_msg":
                                continue
                            state = STATES.get(event["payload"].get("type"))
                            if state:
                                t = datetime.fromisoformat(event["timestamp"].replace("Z", "+00:00")).timestamp()
                                if state == "working":
                                    row = (parent, label, t, None, state)
                                elif row:
                                    row = (parent, label, row[2], t, state)
                    cache[path] = size, row
            except (OSError, ValueError, KeyError, TypeError):
                continue
    return sorted((r for _, r in cache.values() if r), key=lambda r: r[2])


def draw(rows, now, mode, width, color):
    def paint(s, code):
        return f"\033[{code}m{s}\033[0m" if color else s
    if not rows:
        return "AGENT WATCH  /  Waiting for local subagents…"
    start = rows[0][2]
    end = max(t or now for _, _, _, t, _ in rows)
    span = max(1, end - start)
    n = max(8, min(20, width // 4))
    w = min(70, width - n - 21)
    lines = [paint("AGENT WATCH", "1;96") + "  /  " + mode,
             "root " + rows[0][0][:8] + "  ·  " + datetime.fromtimestamp(start).strftime("%b %d  %H:%M:%S"), ""]
    for _, name, a, b, state in rows:
        if now < a:
            state = "pending"
        elif b is None or now < b:
            state = "working"
        elapsed = max(0, min(now, b or now) - a)
        icon, code = {"pending": ("○",90), "working": ("⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"[int(now*8)%10],96),
                      "done": ("✓",92), "stopped": ("×",93)}[state]
        left = int((a-start)/span * max(0,w-1))
        length = max(1, round((a+elapsed-start)/span*w)-left) if state != "pending" else 0
        bar = (" " * left + "━" * length).ljust(max(w,0),"·") + " " if w >= 8 else ""
        lines.append(paint(f"{icon} {name[:n]:<{n}} {bar}{state:7} {elapsed:5.1f}s", code))
    lines.extend(["", f"Window {span:.1f}s  ·  {len(rows)} agents"])
    return "\n".join(lines)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--days", type=int, default=7, help="scan this many local session dates")
    p.add_argument("--parent", help="parent thread ID prefix")
    mode = p.add_mutually_exclusive_group()
    mode.add_argument("--once", action="store_true")
    mode.add_argument("--replay", action="store_true", help="play latest completed turns at 4x")
    args = p.parse_args()
    cache = {}
    tty = sys.stdout.isatty() and not args.once
    anchor = time.monotonic()
    refresh = 0
    try:
        if tty:
            print("\033[?1049h\033[?25l", end="")
        while True:
            tick = time.monotonic()
            if tick >= refresh:
                all_rows = scan(cache, args.days)
                candidates = [r for r in all_rows if r[0].startswith(args.parent or "")]
                rows = [r for r in candidates if r[0] == candidates[-1][0]]
                # Keep only the latest overlapping group, so old runs don't stretch the chart.
                if rows:
                    first = len(rows) - 1
                    for i in range(first - 1, -1, -1):
                        if (rows[i][3] or float("inf")) >= rows[first][2]:
                            first = i
                    rows = rows[first:]
                if args.replay:
                    tick = anchor = time.monotonic()
                refresh = float("inf") if args.replay else tick + 1
            now = time.time()
            if args.replay:
                if not rows or any(r[3] is None for r in rows):
                    raise SystemExit("Replay needs a group with completed turns.")
                now = rows[0][2] + (tick - anchor)*4
            label = "REPLAY ×4" if args.replay else ("LIVE" if tty else "SNAPSHOT")
            frame = draw(rows, now, label, shutil.get_terminal_size().columns, tty)
            print(("\033[H\033[J" if tty else "") + frame, flush=True)
            if args.once or (not tty and not args.replay) or (args.replay and now >= max(r[3] for r in rows)):
                if tty and args.replay:
                    time.sleep(1.5)
                break
            time.sleep(.12 if tty else .5)
    except KeyboardInterrupt:
        pass
    finally:
        if tty:
            print("\033[0m\033[?25h\033[?1049l", end="", flush=True)


if __name__ == "__main__":
    main()
