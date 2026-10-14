#!/usr/bin/env python3
"""Explicit operator disposal of one verified terminal failed build; dry-run default."""
import argparse
import fcntl
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import stat
import sys
import time

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location(
    "worktree_guards", Path(__file__).with_name("prune-merged-worktrees.py"))
guards = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guards)

MARKER = "packages/public-api/remote-access-dist/.metadata_never_index"
MARKER_BYTES = b"Aglit deploy/generated artifacts are intentionally excluded from Spotlight indexing.\n"


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def directory(path):
    require(path.is_dir() and not path.is_symlink() and path.resolve() == path,
            "missing-or-aliased-directory")


def proof(filename):
    st = filename.lstat()
    require(stat.S_ISREG(st.st_mode) and not filename.is_symlink()
            and st.st_size <= 8192, "invalid-owner-observation-file")
    raw = filename.read_bytes()
    value = json.loads(raw)
    require(isinstance(value, dict) and set(value) == {
        "jobId", "action", "status", "sha", "observedAt", "evidence", "authority"},
        "invalid-owner-observation-fields")
    require(value["action"] == "build" and value["status"] == "failed"
            and value["authority"] in ("authenticated-pipeline-ui", "authenticated-pipeline-runner"),
            "owner-is-not-a-verified-failed-build")
    require(isinstance(value["jobId"], str) and
            re.fullmatch(r"[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}", value["jobId"]),
            "invalid-job-id")
    require(isinstance(value["sha"], str) and re.fullmatch(r"[a-f0-9]{40}", value["sha"]),
            "invalid-source-sha")
    require(type(value["observedAt"]) in (int, float)
            and 0 <= time.time() - value["observedAt"] <= 900,
            "owner-observation-stale-or-future")
    require(isinstance(value["evidence"], str) and 1 <= len(value["evidence"]) <= 1024,
            "missing-owner-evidence")
    return value, hashlib.sha256(raw).hexdigest()


def ignored_disposable(source, name):
    # Failed dependency-only candidates are the narrow first supported scope.
    # Do not inherit the general pruner's wider build-output allowlist.
    parts = Path(name.rstrip("/")).parts
    if parts == ("node_modules",) or (
            len(parts) == 3 and parts[0] == "packages" and parts[2] == "node_modules"):
        return True
    if name == MARKER:
        marker = source / name
        st = marker.lstat()
        return (stat.S_ISREG(st.st_mode) and st.st_nlink == 1
                and st.st_size == len(MARKER_BYTES) and marker.read_bytes() == MARKER_BYTES)
    return False


def inspect(repo, state, observation, refs):
    job, sha = observation["jobId"], observation["sha"]
    root, source = state / "candidates" / job, state / "candidates" / job / "source"
    for path in (state, state / "candidates", root, source):
        directory(path)
    # No candidate payload (sealed or unsealed), archives, manifests or unknown siblings.
    require(sorted(p.name for p in root.iterdir()) == ["source"], "candidate-has-payload-or-unknown-content")
    for container in ("admitted-releases", "release-admissions"):
        parent = state / container
        if os.path.lexists(parent):
            directory(parent)
            require(not os.path.lexists(parent / job), "candidate-has-release-admission")
    entry = next((entry for entry in guards.worktrees(repo)
                  if entry["worktree"] == str(source)), None)
    branch = "refs/heads/codex/pipeline-candidate-" + job
    require(entry and "locked" not in entry and "prunable" not in entry
            and entry.get("branch") == branch and entry.get("HEAD") == sha,
            "registration-lock-branch-or-head-mismatch")
    require((source / ".git").is_file() and not (source / ".git").is_symlink(),
            "not-a-linked-source-worktree")
    require(guards.git(source, "rev-parse", "HEAD").stdout.strip() == sha,
            "source-head-changed")
    require(guards.git(repo, "rev-parse", "--verify", branch).stdout.strip() == sha,
            "candidate-recovery-branch-changed")
    require(guards.merged(repo, sha) == "origin/master", "source-not-in-fetched-master")
    require(not guards.git(source, "status", "--porcelain=v1",
                           "--untracked-files=all", timeout=15).stdout,
            "dirty-staged-or-untracked-source")
    ignored = guards.git(source, "ls-files", "--others", "--ignored",
                         "--exclude-standard", "--directory", "-z", timeout=15).stdout.split("\0")
    ignored = [name for name in ignored if name]
    require(all(ignored_disposable(source, name) for name in ignored),
            "protected-or-unknown-ignored-content")
    require(not guards.is_referenced(refs, root) and not any(
        label + job in refs for label in (
            "pipeline-build-", "pipeline-dependencies-", "pipeline-deploy-", "pipeline-cleanup-")),
        "live-candidate-path-or-job-reference")
    return {"path": str(source), "jobId": job, "head": sha, "branch": branch,
            "ignoredDependencyRoots": sum(name.rstrip("/").endswith("node_modules") for name in ignored),
            "registration": entry}


def free_bytes(path):
    sample = os.statvfs(path)
    return sample.f_bavail * sample.f_frsize


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, required=True)
    parser.add_argument("--state-directory", type=Path, required=True)
    parser.add_argument("--owner-observation", type=Path, required=True)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    require(sys.platform == "darwin", "complete-native-guards-currently-require-macos")
    for p in (args.repo, args.state_directory):
        require(p.is_absolute(), "absolute-path-required")
        directory(p)
    observation, observation_digest = proof(args.owner_observation)
    ledger_dir = args.state_directory / "failed-candidate-retention"
    require(not os.path.lexists(ledger_dir) or
            ledger_dir.is_dir() and not ledger_dir.is_symlink(),
            "invalid-retention-ledger-directory")
    ledger_dir.mkdir(mode=0o700, exist_ok=True)
    directory(ledger_dir)
    lock_fd = os.open(ledger_dir / ".lock", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    with os.fdopen(lock_fd, "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        record = {"observedAt": time.time(), "action": "keep", "jobId": observation["jobId"],
                  "ownerEvidence": observation["evidence"], "ownerObservedAt": observation["observedAt"],
                  "ownerObservationSha256": observation_digest}
        before = free_bytes(args.state_directory)
        try:
            guards.git(args.repo, "fetch", "origin", "master", timeout=15)
            record.update(inspect(args.repo, args.state_directory, observation,
                                  guards.runtime_references()))
            record["action"] = "would-remove"
            if args.apply:
                fresh, digest = proof(args.owner_observation)
                require(digest == observation_digest and fresh == observation,
                        "owner-observation-changed")
                latest = inspect(args.repo, args.state_directory, fresh, guards.runtime_references())
                require(latest == {key: record[key] for key in latest},
                        "candidate-changed-during-inspection")
                final_owner, final_digest = proof(args.owner_observation)
                require(final_owner == observation and final_digest == observation_digest,
                        "owner-observation-changed")
                # Git performs the final source/registration check; never force.
                guards.git(args.repo, "worktree", "remove", "--", latest["path"], timeout=180)
                require(not Path(latest["path"]).exists(), "source-removal-incomplete")
                require(guards.git(args.repo, "rev-parse", "--verify", latest["branch"]).stdout.strip()
                        == latest["head"], "recovery-branch-verification-failed")
                record["action"] = "removed"
                # Keep the now-empty candidate directory and all source recovery refs.
        except Exception as error:
            record.update(action="keep", reason=str(error) if isinstance(error, ValueError)
                          else "guard-or-removal-unavailable")
            if isinstance(error, guards.ReferenceInventoryUnavailable):
                record["deferredDetail"] = error.detail
            if not isinstance(error, ValueError):
                record["errorCategory"] = type(error).__name__
        record.pop("registration", None)
        record.update(freeBytesBefore=before, freeBytesAfter=free_bytes(args.state_directory))
        record["netFreeBytes"] = record["freeBytesAfter"] - before
        filename = ledger_dir / (str(time.time_ns()) + "-" + observation["jobId"] + ".json")
        with filename.open("x") as out:
            json.dump(record, out, sort_keys=True)
            out.flush()
            os.fsync(out.fileno())
        print(json.dumps(record, sort_keys=True))
        return 0 if record["action"] in ("would-remove", "removed") else 1


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as error:
        print(json.dumps({"action": "keep", "reason": str(error) if isinstance(error, ValueError)
                          else "collector-unavailable", "errorCategory": type(error).__name__}))
        raise SystemExit(1)
