#!/usr/bin/env python3
"""GSD index: does a model's work ship, and how much human effort does it take?

Joins one Aglit desktop profile (storage-v2.sqlite + agents/*/sessions/*) to the
repository's git history via Codex-Thread-Id or Aglit-Chat-Id commit trailers. Everything is
read-only. Human message text is classified in-process; only counts are printed.
See docs/benchmarks/gsd-index.md for definitions and caveats.

Usage:
  python3 scripts/diagnostics/gsd-index.py [--profile DIR] [--repo DIR] [--min-coverage 0.6]
"""
import argparse
import collections
import datetime
import glob
import json
import os
import re
import sqlite3
import subprocess

DEFAULT_PROFILE = "~/Library/Application Support/Aglit Computer Use (Staging)/Aglit AI (Staging)"
HUMAN_SOURCES = {"p1_chat", "queued_user_message", "native_user_input", "waiting_user_reply",
                 "tool_rejection_reason", "approval_oversight_decision"}
DONE_RESOLUTIONS = {"completed", "merged"}
EXCLUDED_RESOLUTIONS = {"duplicate", "other"}
CODE_TOOL = re.compile(r"terminal|shell|exec|command|edit|patch|write|git")
# A follow-up that says the agent got something wrong. Everything else (more work,
# go-aheads, status checks) is a person steering, not a person repairing.
CORRECTION = re.compile(
    r"\b(no|not|wrong|still|doesn'?t|didn'?t|isn'?t|broken|again|instead|undo|revert|incorrect|fail(ed|s)?)\b")


def parse_ts(value):
    return datetime.datetime.fromisoformat(str(value).replace("Z", "+00:00")).timestamp()


def message_text(entry):
    content = entry.get("content")
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return " ".join(part.get("text", "") for part in content if isinstance(part, dict))
    return ""


def is_human(entry):
    if entry.get("role") != "user":
        return False
    meta = entry.get("metadata") or {}
    source = meta.get("source")
    return source in HUMAN_SOURCES or (source is None and bool(meta.get("author")) and not meta.get("excludeFromLLM"))


def git(repo, *args):
    return subprocess.run(["git", "-C", repo, *args], capture_output=True, text=True, check=True).stdout


def load_commits(repo, since):
    """Typed thread/chat keys -> commits, master commits, and daily trailer coverage."""
    log = git(repo, "log", "--all", f"--since={since}", "--date=short",
              "--format=%H%x1f%ad%x1f%(trailers:key=Codex-Thread-Id,valueonly,separator=%x2C)%x1f"
              "%(trailers:key=Aglit-Chat-Id,valueonly,separator=%x2C)%x1f"
              "%(trailers:key=Chat-Session-Id,valueonly,separator=%x2C)%x1e")
    by_thread = collections.defaultdict(list)
    per_day = collections.defaultdict(lambda: [0, 0])
    for record in log.split("\x1e"):
        parts = record.strip("\n").split("\x1f")
        if len(parts) != 5:
            continue
        sha, day, threads, chats, legacy_chats = parts
        keys = {("thread", t.strip().lower()) for t in threads.split(",") if t.strip()}
        keys.update(("chat", t.strip()) for t in (chats + "," + legacy_chats).split(",") if t.strip())
        per_day[day][0] += 1
        per_day[day][1] += bool(keys)
        for key in keys:
            by_thread[key].append(sha)
    on_master = set(git(repo, "rev-list", "master", f"--since={since}").split())
    coverage = {day: linked / total for day, (total, linked) in per_day.items() if total}
    return by_thread, on_master, coverage


def load_sessions(profile, gap_cap_s, batch_size):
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
    per_hour = collections.Counter(str(t.get("createdAt"))[:13] for t in tasks.values())

    for cfg_path in glob.glob(f"{profile}/agents/*/sessions/*/session-config.json"):
        try:
            cfg = json.load(open(cfg_path))
        except (OSError, ValueError):
            continue
        task = tasks.get(cfg.get("taskId"))
        if not task or task.get("resolution") in EXCLUDED_RESOLUTIONS or cfg.get("taskId") in scheduled:
            continue
        events, code_tools, corrections, other_follow_ups, human_chars = [], 0, 0, 0, 0
        seen_request = False
        for chunk in sorted(glob.glob(os.path.join(os.path.dirname(cfg_path), "timeline", "*.jsonl"))):
            for line in open(chunk, errors="ignore"):
                try:
                    entry = json.loads(line)
                    ts = parse_ts(entry["timestamp"])
                except (ValueError, KeyError):
                    continue
                human = is_human(entry)
                if human:
                    if seen_request:
                        text = message_text(entry)
                        human_chars += len(text)
                        if CORRECTION.search(text.lower()):
                            corrections += 1
                        else:
                            other_follow_ups += 1
                    seen_request = True
                elif entry.get("role") == "tool" and CODE_TOOL.search(
                        str((entry.get("metadata") or {}).get("resolvedToolId", "")).lower()):
                    code_tools += 1
                events.append((ts, human))
        if not events:
            continue
        events.sort()
        active_s = sum(min(b[0] - a[0], gap_cap_s) for a, b in zip(events, events[1:]) if not b[1])
        yield dict(
            model=(cfg.get("providerSettings") or {}).get("chatModel") or "unknown",
            thread=(cfg.get("nativeCodexHistory") or {}).get("threadId"),
            chat=os.path.basename(os.path.dirname(cfg_path)),
            day=str(task.get("createdAt"))[:10],
            batch=per_hour[str(task.get("createdAt"))[:13]] >= batch_size,
            code=code_tools >= 20,
            done=task.get("status") == "completed" and task.get("resolution") in DONE_RESOLUTIONS,
            corrections=corrections, follow_ups=corrections + other_follow_ups,
            human_chars=human_chars, active_min=active_s / 60,
        )


def pct(part, whole):
    return f"{100 * part / whole:.0f}%" if whole else "-"


def report(rows, min_tasks):
    groups = collections.defaultdict(list)
    for r in rows:
        groups["all models" + (" [batch]" if r["batch"] else "")].append(r)
        groups[r["model"] + (" [batch]" if r["batch"] else "")].append(r)
    print("| group | sessions | measurable code sessions | shipped to master | human chars / shipped session "
          "| corrections share of follow-ups | agent min / correction | ghost |")
    print("|---|---|---|---|---|---|---|---|")
    for name, rs in sorted(groups.items(), key=lambda kv: (kv[0].endswith("[batch]"), -len(kv[1]))):
        if len(rs) < min_tasks:
            continue
        code = [r for r in rs if r["code"] and r["measurable"]]
        shipped = [r for r in code if r["shipped"]]
        corrections = sum(r["corrections"] for r in rs)
        follow_ups = sum(r["follow_ups"] for r in rs)
        active = sum(r["active_min"] for r in rs)
        ghosts = sum(1 for r in rs if not r["done"] and not r["shipped"] and r["follow_ups"] == 0)
        effort = f"{sum(r['human_chars'] for r in shipped) / len(shipped):.0f}" if shipped else "-"
        per_correction = f"{active / corrections:.0f}" if corrections else f">{active:.0f}"
        print(f"| {name} | {len(rs)} | {len(code)} | {pct(len(shipped), len(code))} | {effort} "
              f"| {pct(corrections, follow_ups)} | {per_correction} | {pct(ghosts, len(rs))} |")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--profile", default=DEFAULT_PROFILE, help="desktop app userData profile directory")
    parser.add_argument("--repo", default="~/Projects/monorepo", help="git checkout the sessions committed to")
    parser.add_argument("--min-coverage", type=float, default=0.6,
                        help="skip days where fewer commits than this carry a chat/thread trailer")
    parser.add_argument("--commit", help="report attribution coverage for one commit")
    parser.add_argument("--min-tasks", type=int, default=10, help="hide groups with fewer sessions")
    parser.add_argument("--gap-cap-min", type=float, default=5, help="longer gaps count as waiting, not agent work")
    parser.add_argument("--batch-size", type=int, default=10, help="tasks created in one hour that mark a scripted batch")
    args = parser.parse_args()

    profile, repo = os.path.expanduser(args.profile), os.path.expanduser(args.repo)
    rows = list(load_sessions(profile, args.gap_cap_min * 60, args.batch_size))
    since = min((r["day"] for r in rows), default="2026-01-01")
    by_thread, on_master, coverage = load_commits(repo, since)
    for r in rows:
        commits = set(by_thread.get(("chat", r["chat"]), []))
        if r["thread"]:
            commits.update(by_thread.get(("thread", r["thread"].lower()), []))
        r["shipped"] = any(sha in on_master for sha in commits)
        r["measurable"] = coverage.get(r["day"], 0) >= args.min_coverage

    good_days = sorted(d for d, c in coverage.items() if c >= args.min_coverage)
    print(f"{len(rows)} sessions from {profile}")
    print(f"trailer coverage >= {args.min_coverage:.0%} on {len(good_days)} of {len(coverage)} days"
          + (f" ({good_days[0]} .. {good_days[-1]})" if good_days else "")
          + "; shipped rate only counts sessions created on those days\n")
    if args.commit:
        sha = git(repo, "rev-parse", "--verify", f"{args.commit}^{{commit}}").strip()
        keys = [key for key, commits in by_thread.items() if sha in commits]
        matches = [r for r in rows if ("chat", r["chat"]) in keys or
                   (r["thread"] and ("thread", r["thread"].lower()) in keys)]
        print(f"commit {sha}: trailer coverage {int(bool(keys))}/1; matched sessions {len(matches)}; "
              f"on master: {sha in on_master}")
    report(rows, args.min_tasks)


if __name__ == "__main__":
    main()
