#!/usr/bin/env python3
"""Remove old, clean Git worktrees whose commits reached master.

The default is an inventory. --apply is deliberately required for deletion.
This operates on source worktrees only, never managed app generations or user data.
"""

import argparse
import json
import os
from pathlib import Path
import plistlib
import subprocess
import sys
import time


def run(argv, *, timeout=30, check=True):
    result = subprocess.run(argv, capture_output=True, text=True, timeout=timeout)
    if check and result.returncode:
        raise RuntimeError(f"{argv[0]} failed ({result.returncode}): {result.stderr.strip()}")
    return result


def git(repo, *args, timeout=30, check=True):
    return run(["git", "--no-optional-locks", "-C", str(repo), *args], timeout=timeout, check=check)


def worktrees(repo):
    result = git(repo, "worktree", "list", "--porcelain")
    for block in result.stdout.strip().split("\n\n"):
        entry = {}
        for line in block.splitlines():
            key, _, value = line.partition(" ")
            entry[key] = value
        if entry.get("worktree"):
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


def runtime_references():
    ps = run(["/bin/ps", "-axo", "args="], timeout=30)
    lsof = run(["/usr/sbin/lsof", "-nP", "-Fpn"], timeout=60)
    if lsof.stderr.strip():
        raise RuntimeError("Incomplete open-file inventory; cleanup deferred")
    return ps.stdout + "\n" + lsof.stdout


def is_referenced(refs, path):
    exact = str(path)
    return exact + "/" in refs or exact in refs.splitlines()


def merged(repo, head):
    # Local master includes accepted changes that may not yet be pushed. The
    # remote tracking ref also catches merges fetched before local fast-forward.
    for ref in ("master", "origin/master"):
        if git(repo, "rev-parse", "--verify", "-q", ref, check=False).returncode == 0:
            if git(repo, "merge-base", "--is-ancestor", head, ref, check=False).returncode == 0:
                return ref
    return None


def checkout_age_seconds(repo, path):
    age_path = path / ".git"
    git_dir = git(path, "rev-parse", "--absolute-git-dir").stdout.strip()
    timestamps = [path.stat().st_mtime, age_path.stat().st_mtime]
    # Index refreshes happen during read-only status audits. Use checkout/ref
    # changes, not those refreshes, as the activity watermark; dirty/staged work
    # is independently protected below.
    for metadata in (Path(git_dir) / "HEAD", Path(git_dir) / "logs" / "HEAD"):
        if metadata.exists():
            timestamps.append(metadata.stat().st_mtime)
    return time.time() - max(timestamps)


def inspect(repo, path, entry, *, allowed_roots, min_age_seconds, refs):
    record = {"path": str(path), "action": "keep"}
    if path == repo:
        record["reason"] = "main-checkout"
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
        head = git(path, "rev-parse", "HEAD").stdout.strip()
        merged_into = merged(repo, head)
        if not merged_into:
            record["reason"] = "unmerged-commit"
            return record
        if git(path, "status", "--porcelain=v1", "--untracked-files=all", timeout=45).stdout:
            record["reason"] = "dirty-or-untracked"
            return record
        ignored = git(path, "ls-files", "--others", "--ignored", "--exclude-standard", "--directory", timeout=45).stdout.splitlines()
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
    parser.add_argument("--install-launch-agent", action="store_true")
    args = parser.parse_args()
    repo = args.repo.absolute()
    allowed_roots = tuple(root.absolute() for root in
                          (args.allowed_root or [repo.parent, Path("/private/tmp")]))
    if not repo.is_dir() or repo.is_symlink() or repo.resolve() != repo:
        parser.error("repository must be an existing, non-symlinked directory")
    if args.min_age_hours < 0:
        parser.error("minimum age must be nonnegative")
    if args.max_removals < 1:
        parser.error("--max-removals must be positive")
    if git(repo, "rev-parse", "--show-toplevel").stdout.strip() != str(repo):
        parser.error("--repo must be the main repository root")
    if args.install_launch_agent:
        install_launch_agent(repo, allowed_roots)
        return
    if args.fetch:
        fetch = git(repo, "fetch", "--quiet", "origin", "master", timeout=120, check=False)
        if fetch.returncode:
            print(json.dumps({"warning": "fetch-failed", "detail": fetch.stderr.strip()[:240]}), file=sys.stderr)
    refs = runtime_references()
    records = []
    removed_count = 0
    for entry in worktrees(repo):
        path = Path(entry["worktree"])
        record = inspect(repo, path, entry, allowed_roots=allowed_roots,
                         min_age_seconds=args.min_age_hours * 3600, refs=refs)
        if args.apply and record["action"] == "would-remove" and removed_count >= args.max_removals:
            record.update(action="keep", reason="per-run-removal-limit")
        if args.apply and record["action"] == "would-remove":
            # The checkout or process set may have changed since the inventory.
            latest = inspect(repo, path, entry, allowed_roots=allowed_roots,
                             min_age_seconds=args.min_age_hours * 3600,
                             refs=runtime_references())
            if latest["action"] == "would-remove":
                removed = git(repo, "worktree", "remove", "--", str(path), timeout=180, check=False)
                if removed.returncode:
                    record.update(action="keep", reason="git-remove-failed", detail=removed.stderr.strip()[:240])
                else:
                    record["action"] = "removed"
                    removed_count += 1
                    branch = record.get("branch")
                    if branch and branch.startswith("refs/heads/"):
                        branch_result = git(repo, "branch", "-d", "--", branch.removeprefix("refs/heads/"), check=False)
                        record["branchDeleted"] = branch_result.returncode == 0
            else:
                record = latest
        records.append(record)
        print(json.dumps(record, sort_keys=True), flush=True)
    if args.apply and any(item["action"] == "removed" for item in records):
        git(repo, "worktree", "prune")
    print(json.dumps({"summary": {key: sum(item["action"] == key for item in records)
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
        "RunAtLoad": True,
        "StartInterval": 3600,
        "StandardOutPath": str(log_dir / "prune-merged-worktrees.log"),
        "StandardErrorPath": str(log_dir / "prune-merged-worktrees.err"),
        "ProcessType": "Background",
        "LowPriorityIO": True,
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
