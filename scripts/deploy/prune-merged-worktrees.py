#!/usr/bin/env python3
"""Remove old, clean Git worktrees whose commits reached master.

The default is an inventory. --apply is deliberately required for deletion.
This operates on source worktrees only, never managed app generations or user data.
"""

import argparse
import json
import math
import os
from pathlib import Path
import plistlib
import re
import subprocess
import sys
import time


def run(argv, *, timeout=30, check=True):
    result = subprocess.run(argv, capture_output=True, text=True, timeout=timeout)
    if check and result.returncode:
        raise RuntimeError(f"{argv[0]} failed ({result.returncode}): {result.stderr.strip()}")
    return result


def git(repo, *args, timeout=5, check=True):
    return run(["git", "--no-optional-locks", "-C", str(repo), *args], timeout=timeout, check=check)


def worktrees(repo):
    result = git(repo, "worktree", "list", "--porcelain", "-z", timeout=10)
    entry = {}
    for field in result.stdout.split("\0"):
        if not field:
            if entry:
                if not entry.get("worktree"):
                    raise RuntimeError("Malformed worktree registration")
                yield entry
                entry = {}
            continue
        key, _, value = field.partition(" ")
        entry[key] = value
    if entry:
        if not entry.get("worktree"):
            raise RuntimeError("Malformed worktree registration")
        yield entry


def disposable_ignored(path):
    """Recognize rebuildable outputs; protect secrets, homes and unknown files."""
    parts = Path(path.rstrip("/")).parts
    if not parts:
        return False
    if parts[0] in {"node_modules", ".nx", ".build-logs", ".gradle-local"}:
        return True
    if len(parts) < 3 or parts[0] != "packages":
        return False
    if parts[1:4] == ("desktop-app", "api", "node_modules"):
        return True
    # Desktop caches/compiler generations can hold runtime pins or signed output.
    if parts[1] == "desktop-app" and parts[2] != "node_modules":
        return False
    if parts[2] in {"node_modules", "dist", ".cache", ".wrangler"}:
        return True
    if parts[2].startswith("dist-"):
        return True
    if parts[-1].endswith(".tsbuildinfo"):
        return True
    if parts[1:3] == ("desktop-app", "native") and ".build" in parts[3:]:
        return True
    if parts[1:4] == ("default-workspace", "src", "tools") and "generated" in parts[4:]:
        return True
    if len(parts) >= 4 and parts[2:4] == ("src", "generated"):
        return True
    if len(parts) >= 5 and parts[2:5] == ("api", "src", "generated"):
        return True
    if parts[1] == "desktop-app" and parts[2:4] == ("public", "remote-access"):
        return True
    if parts[1] == "public-api" and parts[2:4] == ("remote-access-dist", "assets"):
        return True
    return False


def deferred_detail(stage, error, timeout):
    # Emit only known stage/category/bound values, never process arguments,
    # native inventory contents, credential-helper output or exception text.
    category = ("timeout" if isinstance(error, subprocess.TimeoutExpired)
                else "os-error" if isinstance(error, OSError) else "command-failed")
    return {"stage": stage, "category": category, "timeoutSeconds": timeout}


class ReferenceInventoryUnavailable(RuntimeError):
    def __init__(self, detail):
        self.detail = detail
        super().__init__(detail["stage"] + ":" + detail["category"])


def native_inventory(argv, stage, timeout):
    try:
        return run(argv, timeout=timeout)
    except (OSError, RuntimeError, subprocess.TimeoutExpired) as error:
        raise ReferenceInventoryUnavailable(deferred_detail(stage, error, timeout)) from None


def runtime_references():
    ps = native_inventory(["/bin/ps", "-axo", "args="], "native-ps", 3)
    # A complete real launchd inventory took 13.3s on Agle. Give it a bounded
    # 20s window; partial/error inventories still defer every deletion.
    lsof = native_inventory(["/usr/sbin/lsof", "-nP", "-Fpn"], "native-lsof", 20)
    if lsof.stderr.strip():
        raise ReferenceInventoryUnavailable({"stage": "native-lsof",
            "category": "incomplete-output", "timeoutSeconds": 20})
    return ps.stdout + "\n" + lsof.stdout


def is_referenced(refs, path):
    exact = str(path)
    # A path may be an argv token, cwd, open file, or a /var alias on macOS.
    aliases = {exact}
    if exact.startswith("/private/"):
        aliases.add(exact.removeprefix("/private"))
    return any(alias in refs for alias in aliases)


def merged(repo, head):
    # Local master may contain unpublished commits and is not release authority.
    if git(repo, "merge-base", "--is-ancestor", head, "origin/master", timeout=5, check=False).returncode == 0:
        return "origin/master"
    return None


def checkout_age_seconds(repo, path):
    age_path = path / ".git"
    git_dir = git(path, "rev-parse", "--absolute-git-dir").stdout.strip()
    timestamps = [path.stat().st_mtime, age_path.stat().st_mtime]
    head_file = Path(git_dir) / "HEAD"
    if head_file.exists():
        timestamps.append(head_file.stat().st_mtime)
    # Git maintenance rewrites logs/HEAD even when this checkout has not moved.
    # Its filesystem mtime therefore makes inactive trees appear perpetually
    # recent. Read the actual newest reflog event instead; never use commit time,
    # since a fresh reset/checkout can select an old commit. HEAD/root mtimes still
    # protect fresh checkouts without a reflog, and dirty/staged work is checked
    # independently below.
    reflog = Path(git_dir) / "logs" / "HEAD"
    if reflog.exists():
        # Read the exact checkout log. `git reflog show HEAD` can silently fall
        # back to a branch log when this file is malformed. Bound the tail read;
        # an oversized/incomplete last event is unknown activity and must defer.
        with reflog.open("rb") as handle:
            handle.seek(0, os.SEEK_END)
            handle.seek(max(0, handle.tell() - 65536))
            tail = handle.read(65536)
        event = tail.splitlines()[-1] if tail.endswith(b"\n") else b""
        match = re.fullmatch(rb"[0-9a-f]{40,64} [0-9a-f]{40,64} .+ ([0-9]{1,12}) [+-][0-9]{4}\t[^\r\n]*", event)
        if not match:
            raise RuntimeError("Cannot establish latest checkout activity from HEAD reflog")
        timestamps.append(int(match.group(1)))
    return time.time() - max(timestamps)


def default_allowed_roots(repo):
    roots = [repo.parent, Path("/private/tmp")]
    # Deploy launchers run in isolated worktrees. Their parent is often /tmp,
    # so also include the main checkout's sibling worktrees. Only registered
    # worktrees are inspected; explicit --allowed-root still overrides this.
    common = Path(git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir").stdout.strip())
    if common.name == ".git" and common.is_dir():
        roots.append(common.resolve().parent.parent)
    return tuple(dict.fromkeys(roots))


def inspect(repo, path, entry, *, allowed_roots, min_age_seconds, refs):
    record = {"path": str(path), "action": "keep"}
    if path == repo or (path / ".git").is_dir():
        record["reason"] = "main-checkout"
        return record
    if entry.get("branch") == "refs/heads/master":
        record["reason"] = "integration-checkout"
        return record
    if "locked" in entry:
        record["reason"] = "locked-worktree"
        return record
    if not path.is_dir() or path.is_symlink() or path.resolve() != path:
        record["reason"] = "missing-or-symlinked"
        return record
    if not any(root in path.parents for root in allowed_roots):
        record["reason"] = "outside-allowed-root"
        return record
    if is_referenced(refs, path):
        record["reason"] = "live-process-or-open-file"
        return record
    try:
        if checkout_age_seconds(repo, path) < min_age_seconds:
            record["reason"] = "recent-checkout"
            return record
        head = git(path, "rev-parse", "HEAD", timeout=5).stdout.strip()
        record["head"] = head
        merged_into = merged(repo, head)
        if not merged_into:
            record["reason"] = "unmerged-commit"
            return record
        # Any untracked directory already blocks removal; enumerating every file
        # beneath it adds IO without changing eligibility. Git still reports
        # tracked/staged changes and untracked files at the checkout root.
        if git(path, "status", "--porcelain=v1", "--untracked-files=normal", timeout=5).stdout:
            record["reason"] = "dirty-or-untracked"
            return record
        ignored = git(path, "ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z", timeout=5).stdout.split("\0")
        ignored = [name for name in ignored if name]
        protected = [name for name in ignored if not disposable_ignored(name)]
        if protected:
            record["reason"] = "protected-ignored-content"
            record["sample"] = protected[:5]
            return record
        record.update(action="would-remove", mergedInto=merged_into, ignoredOutputs=len(ignored))
        if entry.get("branch"):
            record["branch"] = entry["branch"]
    except (OSError, RuntimeError, subprocess.TimeoutExpired) as error:
        record["reason"] = "inspection-failed"
        record["detail"] = str(error)[:240]
    return record


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=Path(__file__).resolve().parents[2])
    parser.add_argument("--allowed-root", type=Path, action="append",
                        help="Repeat to include multiple checkout locations")
    parser.add_argument("--min-age-hours", type=float, default=48)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--fetch", action="store_true", help="Refresh origin/master before inspection")
    parser.add_argument("--max-removals", type=int, default=2)
    parser.add_argument("--budget-seconds", type=float, default=30)
    parser.add_argument("--install-launch-agent", action="store_true")
    args = parser.parse_args()
    repo = args.repo.absolute()
    if not repo.is_dir() or repo.is_symlink() or repo.resolve() != repo:
        parser.error("repository must be an existing, non-symlinked directory")
    if not math.isfinite(args.min_age_hours) or args.min_age_hours < 0:
        parser.error("minimum age must be nonnegative")
    if not math.isfinite(args.budget_seconds) or not 0 < args.budget_seconds <= 120:
        parser.error("budget must be positive and at most 120 seconds")
    if args.max_removals < 1:
        parser.error("--max-removals must be positive")
    if git(repo, "rev-parse", "--show-toplevel").stdout.strip() != str(repo):
        parser.error("--repo must be the main repository root")
    allowed_roots = tuple(root.absolute() for root in args.allowed_root) if args.allowed_root else default_allowed_roots(repo)
    if args.install_launch_agent:
        install_launch_agent(repo, allowed_roots)
        return
    # Enumerate all registrations before any mutation. Unknown rows are retained.
    entries = list(worktrees(repo))
    deadline = time.monotonic() + args.budget_seconds
    blocker = None
    blocker_detail = None
    if args.fetch:
        try:
            git(repo, "fetch", "--quiet", "origin", "refs/heads/master:refs/remotes/origin/master", timeout=15)
        except (RuntimeError, subprocess.TimeoutExpired) as error:
            blocker = "master-fetch-failed"
            blocker_detail = deferred_detail("git-fetch", error, 15)
    try:
        refs = "" if blocker else runtime_references()
    except (OSError, RuntimeError, subprocess.TimeoutExpired) as error:
        refs = ""
        blocker = "native-reference-inventory-unavailable"
        blocker_detail = (error.detail if isinstance(error, ReferenceInventoryUnavailable)
                          else {"stage": "native-inventory", "category": "unavailable"})
    records = []
    removed_count = 0
    for entry in entries:
        path = Path(entry["worktree"])
        reason = blocker
        if time.monotonic() >= deadline:
            reason = reason or "inspection-budget-exhausted"
        if removed_count >= args.max_removals:
            reason = reason or "per-run-removal-limit"
        if reason:
            record = {"path": str(path), "action": "keep", "reason": reason}
            if blocker_detail:
                record["deferredDetail"] = blocker_detail
        else:
            record = inspect(repo, path, entry, allowed_roots=allowed_roots,
                             min_age_seconds=args.min_age_hours * 3600, refs=refs)
        if args.apply and record["action"] == "would-remove":
            # Re-read registration, Git state and native references immediately
            # before non-force removal. A new lock, branch, commit or user file wins.
            try:
                current = next((item for item in worktrees(repo) if item["worktree"] == str(path)), None)
                if current != entry or time.monotonic() >= deadline:
                    latest = {"path": str(path), "action": "keep", "reason": "registration-changed-or-budget-exhausted"}
                else:
                    latest = inspect(repo, path, current, allowed_roots=allowed_roots,
                                     min_age_seconds=args.min_age_hours * 3600,
                                     refs=runtime_references())
                if latest["action"] == "would-remove" and latest.get("head") == record.get("head"):
                    removed = git(repo, "worktree", "remove", "--", str(path), timeout=30, check=False)
                    if removed.returncode:
                        record.update(action="keep", reason="git-remove-failed", detail=removed.stderr.strip()[:240])
                    else:
                        record["action"] = "removed"
                        removed_count += 1
                        # Keep branch refs as recovery pointers; never delete remote refs.
                else:
                    record = latest
                    if record["action"] == "would-remove":
                        record.update(action="keep", reason="head-changed")
            except (OSError, RuntimeError, subprocess.TimeoutExpired) as error:
                record.update(action="keep", reason="removal-deferred", detail=str(error)[:240])
                if isinstance(error, ReferenceInventoryUnavailable):
                    record["deferredDetail"] = error.detail
        records.append(record)
        print(json.dumps(record, sort_keys=True), flush=True)
    # Never prune unrelated missing registrations or delete recovery branch refs.
    print(json.dumps({"observedAt": time.time(), "registeredCount": len(entries),
                      "representedCount": len(records),
                      "summary": {key: sum(item["action"] == key for item in records)
                                  for key in ("removed", "would-remove", "keep")}}, sort_keys=True))


def install_launch_agent(repo, allowed_roots):
    if sys.platform != "darwin":
        raise RuntimeError("LaunchAgent installation is supported on macOS only")
    label = "ai.aglit.prune-merged-worktrees"
    launch_dir = Path.home() / "Library/LaunchAgents"
    log_dir = Path.home() / ".aglit-ai/maintenance"
    launch_dir.mkdir(parents=True, exist_ok=True)
    log_dir.mkdir(parents=True, exist_ok=True)
    plist = launch_dir / (label + ".plist")
    program_args = [sys.executable, str(Path(__file__).resolve()), "--repo", str(repo)]
    for root in allowed_roots:
        program_args.extend(("--allowed-root", str(root)))
    program_args.extend(("--apply", "--fetch", "--min-age-hours", "48", "--max-removals", "2"))
    config = {
        "Label": label,
        "ProgramArguments": program_args,
        # launchd does not load the shell profile. Git's HTTPS credential helper
        # invokes `gh`, which is installed by Homebrew on managed Macs.
        "EnvironmentVariables": {
            "PATH": "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
        },
        "RunAtLoad": True,
        "StartInterval": 3600,
        "StandardOutPath": str(log_dir / "prune-merged-worktrees.log"),
        "StandardErrorPath": str(log_dir / "prune-merged-worktrees.err"),
        # Background I/O throttling can make Git/lsof miss the safety deadlines
        # during ordinary deploy writes. Lower CPU priority without starving the
        # bounded reference inventory or weakening any admission check.
        "ProcessType": "Standard",
        "Nice": 15,
    }
    temporary = plist.with_suffix(".plist.tmp")
    temporary.write_bytes(plistlib.dumps(config))
    os.replace(temporary, plist)
    domain = f"gui/{os.getuid()}"
    run(["launchctl", "bootout", domain, str(plist)], check=False)
    run(["launchctl", "bootstrap", domain, str(plist)])
    print(json.dumps({"launchAgent": str(plist), "intervalSeconds": 3600,
                      "minAgeHours": 48}))


if __name__ == "__main__":
    main()
