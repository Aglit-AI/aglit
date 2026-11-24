#!/usr/bin/env python3
"""GSD index: how well each model gets tasks done with little human help.

Reads one Aglit desktop profile read-only (storage-v2.sqlite + agents/*/sessions/*)
and prints aggregates per model. It never prints task or message text.
See docs/benchmarks/gsd-index.md for metric definitions and caveats.

Usage:
  python3 scripts/diagnostics/gsd-index.py [--profile DIR] [--min-tasks N] [--by family]
"""
import argparse
import collections
import datetime
import glob
import json
import os
import sqlite3

DEFAULT_PROFILE = "~/Library/Application Support/Aglit Computer Use (Staging)/Aglit AI (Staging)"
# User-message sources written by a person. Everything else (todo automation,
# manager follow-ups, agent coordination) is the system talking to itself.
HUMAN_SOURCES = {"p1_chat", "queued_user_message", "native_user_input", "waiting_user_reply",
                 "tool_rejection_reason", "approval_oversight_decision"}
DONE_RESOLUTIONS = {"completed", "merged"}
EXCLUDED_RESOLUTIONS = {"duplicate", "other"}


def parse_ts(value):
    return datetime.datetime.fromisoformat(str(value).replace("Z", "+00:00")).timestamp()


def is_human(entry):
    if entry.get("role") != "user":
        return False
    meta = entry.get("metadata") or {}
    source = meta.get("source")
    return source in HUMAN_SOURCES or (source is None and bool(meta.get("author")) and not meta.get("excludeFromLLM"))


def tool_family(tool_id):
    t = (tool_id or "").lower()
    if any(k in t for k in ("browser", "web", "tab", "navigate")):
        return "browser"
    if any(k in t for k in ("screen", "desktop", "computer", "mouse", "keyboard", "app_", "window")):
        return "desktop"
    if any(k in t for k in ("terminal", "shell", "bash", "exec", "command", "file", "edit", "write", "read", "patch", "git")):
        return "code"
    return "other"


def load(profile, gap_cap_s, batch_size):
    db = sqlite3.connect(f"file:{profile}/storage-v2.sqlite?mode=ro", uri=True)
    tasks = {}
    for (value,) in db.execute(
            "select value from storage_entries where namespace='tasks' and key like 'task:%' and deleted=0"):
        try:
            task = json.loads(value)
        except ValueError:
            continue
        tasks[task.get("id")] = task
    scheduled = {tid for (tid,) in db.execute(
        "select distinct task_id from task_runtime_runs where trigger_kind in ('time', 'scenario')")}
    # Many tasks created in the same hour = a scripted batch, reported apart from organic use.
    per_hour = collections.Counter(str(t.get("createdAt"))[:13] for t in tasks.values())
    now = datetime.datetime.now(datetime.timezone.utc).timestamp()

    rows = []
    for cfg_path in glob.glob(f"{profile}/agents/*/sessions/*/session-config.json"):
        try:
            cfg = json.load(open(cfg_path))
        except (OSError, ValueError):
            continue
        task_id = cfg.get("taskId")
        task = tasks.get(task_id)
        if not task or task.get("resolution") in EXCLUDED_RESOLUTIONS or task_id in scheduled:
            continue
        try:
            created = parse_ts(task["createdAt"])
        except (KeyError, ValueError):
            continue
        events = []
        families = collections.Counter()
        for chunk in sorted(glob.glob(os.path.join(os.path.dirname(cfg_path), "timeline", "*.jsonl"))):
            for line in open(chunk, errors="ignore"):
                try:
                    entry = json.loads(line)
                    ts = parse_ts(entry["timestamp"])
                except (ValueError, KeyError):
                    continue
                if entry.get("role") == "tool":
                    families[tool_family((entry.get("metadata") or {}).get("resolvedToolId"))] += 1
                events.append((ts, is_human(entry), entry.get("role")))
        if not events:
            continue
        events.sort()
        start = next((i for i, e in enumerate(events) if e[1]), 0)  # the request itself
        events = events[start:]
        touches = sum(1 for e in events[1:] if e[1])
        active_s = sum(min(b[0] - a[0], gap_cap_s) for a, b in zip(events, events[1:]) if not b[1])
        done_at = None
        if task.get("status") == "completed" and task.get("resolution") in DONE_RESOLUTIONS:
            try:
                done_at = parse_ts(task.get("latestRunFinishedAt") or task["updatedAt"])
            except (KeyError, ValueError):
                pass
        rows.append(dict(
            model=(cfg.get("providerSettings") or {}).get("chatModel") or "unknown",
            family=families.most_common(1)[0][0] if families else "chat",
            done=done_at is not None,
            touches=touches,
            active_min=active_s / 60,
            tools=sum(1 for e in events if e[2] == "tool"),
            hours=(done_at - created) / 3600 if done_at else (now - created) / 3600,
            batch=per_hour[str(task.get("createdAt"))[:13]] >= batch_size,
        ))
    return rows


def km_time_to_done(rows, quantile):
    """Kaplan-Meier: not-done tasks (open or cancelled) are censored at their current age."""
    survival, at_risk = 1.0, len(rows)
    for hours, done in sorted((r["hours"], r["done"]) for r in rows):
        if done:
            survival *= 1 - 1 / at_risk
            if 1 - survival >= quantile:
                return hours
        at_risk -= 1
    return None


def fmt_hours(h):
    if h is None:
        return "never"
    return f"{h * 60:.0f}m" if h < 1 else f"{h:.1f}h" if h < 48 else f"{h / 24:.1f}d"


def pct(part, whole):
    return f"{100 * part / whole:.0f}%" if whole else "-"


def report(rows, key, min_tasks):
    groups = collections.defaultdict(list)
    for r in rows:
        suffix = " [batch]" if r["batch"] else ""
        groups[("organic" if not r["batch"] else "scripted batches") + " (all models)"].append(r)
        groups[key(r) + suffix].append(r)
    print("| group | tasks | min / intervention | fire & forget | GSD (<=2 touches) | ghost | t50 to done | median tools |")
    print("|---|---|---|---|---|---|---|---|")
    for name, rs in sorted(groups.items(), key=lambda kv: -len(kv[1])):
        n = len(rs)
        if n < min_tasks:
            continue
        touches = sum(r["touches"] for r in rs)
        active = sum(r["active_min"] for r in rs)
        mpi = f"{active / touches:.0f}" if touches else f">{active:.0f}"
        tools = sorted(r["tools"] for r in rs)[n // 2]
        print(f"| {name} | {n} | {mpi} "
              f"| {pct(sum(r['done'] and r['touches'] == 0 for r in rs), n)} "
              f"| {pct(sum(r['done'] and r['touches'] <= 2 for r in rs), n)} "
              f"| {pct(sum(not r['done'] and r['touches'] == 0 for r in rs), n)} "
              f"| {fmt_hours(km_time_to_done(rs, 0.5))} | {tools} |")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--profile", default=DEFAULT_PROFILE, help="desktop app userData profile directory")
    parser.add_argument("--min-tasks", type=int, default=10, help="hide groups with fewer tasks")
    parser.add_argument("--by", choices=("model", "family"), default="model",
                        help="group by model, or by model x dominant tool family")
    parser.add_argument("--gap-cap-min", type=float, default=5, help="longer gaps count as waiting, not agent work")
    parser.add_argument("--batch-size", type=int, default=10, help="tasks created in one hour that mark a scripted batch")
    args = parser.parse_args()
    rows = load(os.path.expanduser(args.profile), args.gap_cap_min * 60, args.batch_size)
    key = (lambda r: r["model"]) if args.by == "model" else (lambda r: f"{r['model']} / {r['family']}")
    print(f"{len(rows)} tasks from {os.path.expanduser(args.profile)}\n")
    report(rows, key, args.min_tasks)


if __name__ == "__main__":
    main()
