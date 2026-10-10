#!/usr/bin/env python3
"""Read-only complete registered-worktree census; unknown rows are never omitted."""
import argparse
import collections
import hashlib
import json
import os
from pathlib import Path
import subprocess
import time

MEDIA_ROOTS = ("docs/remote-access", "docs/web-mock-reference", "proof", ".agents/proofs")
MAX_METADATA_BYTES = 65536


def git(repo, *args, timeout=3):
    result = subprocess.run(
        ["git", "-C", str(repo), *args], capture_output=True, timeout=timeout,
    )
    if result.returncode:
        raise RuntimeError(result.stderr.decode(errors="replace")[:240])
    return result.stdout


def registered(repo):
    raw = git(repo, "worktree", "list", "--porcelain", "-z", timeout=10)
    if len(raw) > 4 * 1024 * 1024:
        raise RuntimeError("Registration exceeds the census bound; retain raw inventory separately")
    entries = []
    entry = {}
    for field in raw.decode(errors="strict").split("\0"):
        if not field:
            if entry:
                entries.append(entry)
                entry = {}
            continue
        key, _, value = field.partition(" ")
        entry[key] = value
    if entry:
        entries.append(entry)
    if any(not e.get("worktree") for e in entries):
        raise RuntimeError("Malformed registration; no complete census claim")
    return entries


def bounded_text(path):
    with path.open("rb") as handle:
        data = handle.read(MAX_METADATA_BYTES + 1)
    if len(data) > MAX_METADATA_BYTES:
        raise ValueError("Oversized metadata")
    return data.decode("utf-8", errors="strict")


def sparse_enabled(path):
    result = subprocess.run(
        ["git", "-C", str(path), "config", "--type=bool", "--get", "core.sparseCheckout"],
        capture_output=True, timeout=3,
    )
    if result.returncode == 1:
        return False
    if result.returncode:
        raise RuntimeError(result.stderr.decode(errors="replace")[:240])
    return result.stdout.strip() == b"true"


def inspect(entry):
    path = Path(entry["worktree"])
    row = dict(entry)
    row.update(ownerStatus="unknown", disposition="preserve", allocationBytes=None,
               allocationStatus="unmeasured", sparseStatus="unknown")
    if "locked" in entry:
        row["protection"] = "locked"
    if path.is_symlink():
        row["inspection"] = "symlink-preserved"
        return row
    if not path.is_dir():
        row["inspection"] = "missing-path"
        return row
    try:
        marker = path / ".git"
        if marker.is_dir():
            git_dir = marker
        else:
            text = bounded_text(marker).strip()
            if not text.startswith("gitdir: "):
                raise ValueError("Invalid Git directory marker")
            git_dir = Path(text.removeprefix("gitdir: "))
            if not git_dir.is_absolute():
                git_dir = path / git_dir
        rule_file = git_dir / "info/sparse-checkout"
        enabled = sparse_enabled(path)
        row["sparseEnabled"] = enabled
        row["actualRuleFile"] = str(rule_file)
        row["actualRulesPresent"] = rule_file.is_file()
        row["mediaRootsPresent"] = [p for p in MEDIA_ROOTS if os.path.lexists(path / p)]
        if not row["actualRulesPresent"]:
            row["sparseStatus"] = "enabled-without-rules" if enabled else "full-checkout"
        else:
            rules = bounded_text(rule_file)
            lines = set(line.strip() for line in rules.splitlines() if line.strip())
            row["ruleSha256"] = hashlib.sha256(rules.encode()).hexdigest()
            row["selectsAllDocs"] = bool(lines & {"/docs/", "docs/", "/docs", "docs", "/*", "*", "/**"})
            row["explicitMediaExclusions"] = [
                p for p in MEDIA_ROOTS if "!/" + p + "/" in lines or "!/" + p in lines
            ]
            if not enabled:
                row["sparseStatus"] = "rules-disabled"
            elif row["mediaRootsPresent"]:
                row["sparseStatus"] = "media-materialized"
            elif len(row["explicitMediaExclusions"]) == len(MEDIA_ROOTS):
                row["sparseStatus"] = "explicit-exclusions-and-absent-media"
            else:
                row["sparseStatus"] = "rules-present-exclusions-unverified"
        row["inspection"] = "metadata-read"
    except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired) as error:
        row["inspection"] = "unknown"
        row["detail"] = str(error)[:240]
    return row


def census(repo, budget_seconds=30):
    if not 0 < budget_seconds <= 120:
        raise ValueError("Budget must be greater than zero and at most 120 seconds")
    entries = registered(repo)
    deadline = time.monotonic() + budget_seconds
    rows = []
    for entry in entries:
        if time.monotonic() >= deadline:
            row = dict(entry, inspection="budget-exhausted", ownerStatus="unknown",
                       disposition="preserve", sparseStatus="unknown",
                       allocationStatus="unmeasured", allocationBytes=None)
        else:
            row = inspect(entry)
        rows.append(row)
    return {
        "schemaVersion": 1, "observedAt": time.time(), "repo": str(repo),
        "registeredCount": len(entries), "representedCount": len(rows),
        "registrationComplete": True,
        "metadataComplete": all(r["inspection"] == "metadata-read" for r in rows),
        "summary": {
            "inspections": dict(collections.Counter(r["inspection"] for r in rows)),
            "sparse": dict(collections.Counter(r["sparseStatus"] for r in rows)),
            "dispositions": {"preserve": len(rows)},
        },
        "limitations": [
            "Read-only; no eligibility or deletion authority is inferred.",
            "Owner/run/release-pin/dirty/merge checks require fresh canonical evidence.",
            "Unmeasured allocations are unknown; APFS extents are nonadditive.",
            "Sparse metadata and absent roots do not prove fleet adoption or build readiness.",
        ],
        "worktrees": rows,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, required=True)
    parser.add_argument("--budget-seconds", type=float, default=30)
    args = parser.parse_args()
    try:
        print(json.dumps(census(args.repo, args.budget_seconds), indent=2))
    except (OSError, ValueError, RuntimeError, UnicodeError, subprocess.TimeoutExpired) as error:
        parser.exit(1, str(error) + "\n")


if __name__ == "__main__":
    main()
