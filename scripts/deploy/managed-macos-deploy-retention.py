#!/usr/bin/env python3
"""Collect unused app bundles, never session data or live executable dependencies."""

import argparse
import base64
import contextlib
import fcntl
import hashlib
import io
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import sys
import time


GENERATION = re.compile(r"deploy-\d{8}-\d{6}-[A-Za-z0-9._-]+$")
SESSION_DIRS = {".codex", ".codex-home", "codex-home", "codex-proxy-home"}


def runtime_references():
    # Include executable mappings, cwd and open files, not just Electron's PID.
    # Chrome-owned bridges and provider-owned MCP children outlive their Electron parent.
    commands = subprocess.run(
        ["/bin/ps", "-axo", "args="], capture_output=True, text=True, check=True, timeout=30
    ).stdout
    files = subprocess.run(
        ["/usr/sbin/lsof", "-nP", "-Fpn"], capture_output=True, text=True,
        check=True, timeout=60,
    )
    if files.stderr.strip():
        raise RuntimeError("Incomplete open-file inventory; refusing generation cleanup")
    return commands + "\n" + files.stdout


def session_homes(home):
    support = home / "Library/Application Support"
    homes = [home / ".codex"]
    for name in ("Aglit AI", "Aglit AI (Dev)"):
        user_data = support / name
        homes.extend(user_data / p for p in (
            "codex-proxy-home/.codex", "codex-home", ".codex-home",
        ))
        agents = user_data / "agents"
        if agents.is_dir():
            for agent in agents.iterdir():
                sessions = agent / "sessions"
                if sessions.is_dir():
                    for session in sessions.iterdir():
                        homes.append(session / ".codex-home")
        sessions = user_data / "sessions"
        if sessions.is_dir():
            homes.extend(session / ".codex-home" for session in sessions.iterdir())
    return homes


def walk_error(error):
    raise error


def session_links(homes, *, root=None, preserve=False):
    """Protect bundles targeted by persistent session symlinks; never follow or edit them."""
    targets = []
    preserved = {}
    for home in homes:
        if home.is_symlink() or home.resolve() != home.absolute():
            targets.append(str(home.resolve()))
        if not home.exists():
            continue
        for link in iter_symlinks(home):
            target = link.resolve()
            if root is not None:
                target = preserve_codex_executable(link, target, root, preserved, apply=preserve)
            targets.append(str(target))
    return "\n".join(targets)


def iter_symlinks(root):
    pending = [root]
    while pending:
        with os.scandir(pending.pop()) as entries:
            for entry in entries:
                if entry.is_symlink():
                    yield Path(entry.path)
                elif entry.is_dir(follow_symlinks=False):
                    pending.append(entry.path)


def file_digest(path):
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def preserve_codex_executable(link, target, root, preserved=None, *, apply=True):
    """Detach Codex's arg0 helper links from retired bundles without changing versions."""
    try:
        relative = target.relative_to(root / "generations")
    except ValueError:
        return target
    # Only Codex's generated executable helpers are migrated automatically. Unknown
    # persistent references keep their whole generation until explicitly understood.
    if (not GENERATION.fullmatch(relative.parts[0])
            or link.name not in {"apply_patch", "applypatch", "codex-execve-wrapper"}
            or "/.codex/tmp/arg0/" not in str(link)
            or target.name != "codex" or not target.is_file()
            or "/node_modules/@openai/codex-" not in str(target)):
        return target
    preserved = {} if preserved is None else preserved
    target_stat = target.stat()
    cache_key = (str(target), target_stat.st_ino, target_stat.st_size, target_stat.st_mtime_ns)
    digest = preserved.get(cache_key)
    if digest is None:
        digest = file_digest(target)
        preserved[cache_key] = digest
    # This is retained provider runtime data, outside the disposable generation tree.
    # Content addressing deduplicates identical executables across all old deploys.
    destination = root / "session-runtime" / "codex" / digest / "codex"
    if destination.parent.resolve() != destination.parent:
        raise RuntimeError("Session runtime storage must not contain symlink ancestors")
    if not apply:
        return destination
    destination.parent.mkdir(parents=True, exist_ok=True)
    if destination.exists():
        if (destination.is_symlink()
                or destination.stat().st_mode & 0o777 != target_stat.st_mode & 0o777
                or (digest not in preserved and file_digest(destination) != digest)):
            raise RuntimeError("Preserved Codex executable failed integrity verification")
    else:
        temporary = destination.with_name(".codex-" + str(os.getpid()))
        try:
            shutil.copy2(target, temporary)
            if file_digest(temporary) != digest:
                raise RuntimeError("Codex executable copy failed integrity verification")
            os.replace(temporary, destination)
        finally:
            temporary.unlink(missing_ok=True)
    preserved[digest] = True
    # Do not replace a link another runtime changed during the inventory/copy.
    if not link.is_symlink() or link.resolve() != target:
        raise RuntimeError("Session helper changed during preservation; retry cleanup")
    replacement = link.with_name(link.name + ".retention-" + str(os.getpid()))
    try:
        replacement.symlink_to(destination)
        os.replace(replacement, link)
    finally:
        replacement.unlink(missing_ok=True)
    return destination


def contains_session_data(candidate):
    # Old builds accidentally wrote provider HOME beside the executable. Such a bundle
    # needs an explicit data migration, never automatic recursive removal.
    for directory, dirs, files in os.walk(candidate, followlinks=False, onerror=walk_error):
        if SESSION_DIRS.intersection(dirs + files):
            return True
        if any(name.startswith("rollout-") and name.endswith(".jsonl") for name in files):
            return True
        if "history.jsonl" in files or any(re.match(r"state_\d+\.sqlite", n) for n in files):
            return True
    return False


def contains_release_artifacts(candidate, max_entries=1000000):
    """Retain partial/signed exports without following symlinks; fail closed on limits."""
    visited = 0
    for directory, dirs, files in os.walk(candidate, followlinks=False, onerror=walk_error):
        for name in dirs + files:
            visited += 1
            if (visited > max_entries or name.lower().endswith((".ipa", ".xcarchive"))
                    or name == ".aglit-release-output.json"):
                return True
    return False


def immutable_generation_id(root, app_path):
    try:
        relative = app_path.relative_to(root / "generations")
    except ValueError:
        return None
    if (len(relative.parts) == 2 and GENERATION.fullmatch(relative.parts[0])
            and relative.parts[1] == "Aglit AI.app"):
        return relative.parts[0]
    return None


def validate_rollback_payload(root, rollback, app_path, retired_ids):
    if not rollback.is_file() or rollback.is_symlink():
        raise RuntimeError("Independent verified rollback marker is missing or invalid")
    payload = Path(rollback.read_text().strip())
    generation_id = immutable_generation_id(root, payload)
    archive = payload / "Contents/Resources/app.asar"
    if (not generation_id or payload == app_path or generation_id in retired_ids
            or payload.resolve() != payload or archive.resolve() != archive
            or not archive.is_file() or archive.stat().st_size == 0):
        raise RuntimeError("Independent verified rollback payload is missing or invalid")


def verified_cleanup(promotion_status, expected_active_id, app_path):
    supervisor = (promotion_status or {}).get("supervisor") or {}
    active = (supervisor.get("generations") or {}).get(expected_active_id) or {}
    cleanup = active.get("deployCleanup") or {}
    retired = cleanup.get("generationIds")
    verified = cleanup.get("verifiedGenerationIds")
    if (not expected_active_id or supervisor.get("activeGenerationId") != expected_active_id
            or active.get("status") != "ready" or active.get("appPath") != str(app_path)
            or cleanup.get("status") != "complete"
            or not isinstance(retired, list) or not isinstance(verified, list)
            or any(not isinstance(value, str) for value in retired + verified)
            or not set(retired).issubset(verified)):
        raise RuntimeError("Exact active generation cleanup receipt is incomplete or mismatched")
    return set(retired)


def record_current(root, slug, app_path, *, promotion_status=None, expected_active_id=None):
    """Called only after verified promotion; preserve the prior immutable restart payload."""
    root = Path(root).absolute()
    if root.resolve() != root or root.is_symlink():
        raise RuntimeError("Deploy root must not be a symlink")
    if not re.fullmatch(r"[A-Za-z0-9._-]+", slug):
        raise ValueError("Invalid deployment marker slug")
    app_path = Path(app_path)
    archive = app_path / "Contents/Resources/app.asar"
    if (not app_path.is_absolute() or app_path.resolve() != app_path
            or archive.resolve() != archive or not archive.is_file() or archive.stat().st_size == 0):
        raise RuntimeError("Verified restart payload archive is missing or empty")
    retired_ids = None
    if promotion_status is not None or expected_active_id is not None:
        retired_ids = verified_cleanup(promotion_status, expected_active_id, app_path)
    current = root / "current"
    if current.is_symlink() or current.resolve() != current:
        raise RuntimeError("Current marker directory must not contain symlink ancestors")
    current.mkdir(parents=True, exist_ok=True)
    marker = current / (slug + ".app-path")
    rollback_directory = root / "rollback"
    if rollback_directory.is_symlink() or rollback_directory.resolve() != rollback_directory:
        raise RuntimeError("Rollback marker directory must not contain symlink ancestors")
    rollback_directory.mkdir(exist_ok=True)
    # Runtime launchers read current/*.app-path, so rollback markers must live
    # separately and must never become an active native-host runtime selection.
    rollback = rollback_directory / (slug + ".app-path")
    if marker.is_symlink() or rollback.is_symlink():
        raise RuntimeError("Deployment markers must not be symlinks")
    # Revalidate the independent payload on retry, including after current's atomic
    # replacement committed but its caller lost the result. Never rewrite rollback
    # to an already-deleted serving generation.
    if retired_ids is not None and rollback.exists():
        validate_rollback_payload(root, rollback, app_path, retired_ids)
    if marker.exists():
        previous = Path(marker.read_text().strip())
        if previous == app_path and retired_ids:
            validate_rollback_payload(root, rollback, app_path, retired_ids)
        if previous != app_path:
            # Canonical paths may have been replaced in place. Only an immutable
            # generation can be an independent rollback payload.
            previous_id = immutable_generation_id(root, previous)
            if retired_ids is not None and not previous_id and not previous.exists():
                raise RuntimeError("Prior current marker is not a verified retired generation")
            if previous_id:
                old_archive = previous / "Contents/Resources/app.asar"
                if retired_ids is not None and previous_id in retired_ids and previous.parent.exists():
                    raise RuntimeError("Prior retired generation directory still exists")
                if (previous.resolve() != previous or not old_archive.is_file()
                        or old_archive.stat().st_size == 0):
                    if (retired_ids is None or previous_id not in retired_ids
                            or previous.parent.exists() or previous.parent.is_symlink()):
                        raise RuntimeError("Prior verified rollback payload is missing or empty")
                    validate_rollback_payload(root, rollback, app_path, retired_ids)
                else:
                    atomic_write(rollback, (str(previous) + "\n").encode())
    atomic_write(marker, (str(app_path) + "\n").encode())


def current_references(root):
    current = root / "current"
    if not current.is_dir():
        raise RuntimeError("Missing current deployment markers; refusing cleanup")
    markers = list(current.glob("*.app-path"))
    if not markers:
        raise RuntimeError("No current deployment markers; refusing cleanup")
    rollback = root / "rollback"
    if rollback.is_symlink() or rollback.resolve() != rollback:
        raise RuntimeError("Rollback markers must not contain symlink ancestors")
    markers.extend(rollback.glob("*.app-path"))
    values = []
    for marker in markers:
        value = marker.read_text().strip()
        if not value or not Path(value).is_absolute() or not Path(value).exists():
            raise RuntimeError("Invalid current deployment marker: " + str(marker))
        # A directory and executable can survive a partial bundle deletion. Never
        # prune alternatives when the selected restart payload is already damaged.
        archive = Path(value) / 'Contents/Resources/app.asar'
        if not archive.is_file() or archive.stat().st_size == 0:
            raise RuntimeError('Selected deployment archive is missing or empty: ' + str(archive))
        values.extend((value, str(Path(value).resolve())))
    return "\n".join(values)


def references_path(references, candidate):
    # A slash boundary prevents deploy-1 from matching deploy-10.
    return str(candidate) + "/" in references or str(candidate) in references.splitlines()


def prune(root, *, apply=False, keep=1, min_age_seconds=3600, homes=None,
          get_references=runtime_references, now=None, source_audit=None,
          during_deploy=False, include_retired_artifacts=False):
    root = Path(root).absolute()
    generations = root / "generations"
    if root.is_symlink() or generations.is_symlink() or root.resolve() != root:
        raise RuntimeError("Deploy root and generations must not be symlinks")
    if keep < 1 or min_age_seconds < 60:
        raise ValueError("Keep at least one generation and a minimum age of 60 seconds")
    now = time.time() if now is None else now
    # Default: wait until the guest deploy lock is gone so we cannot collect a
    # generation that promotion is still writing. Pre-stage reclaim passes
    # during_deploy when the lock is held but the candidate stage does not exist
    # yet; current-marker and live-process checks still protect the serving app.
    if not during_deploy and list(root.glob(".guest-deploy-lock-*")):
        raise RuntimeError("Guest deployment in progress; retry after it releases its lock")
    markers = current_references(root)
    references = get_references()
    links = session_links(session_homes(Path.home()) if homes is None else homes,
                          root=root, preserve=apply)
    candidates = sorted(
        (p for p in generations.iterdir()
         if not p.is_symlink() and p.is_dir() and GENERATION.fullmatch(p.name)),
        key=lambda p: p.stat().st_mtime, reverse=True,
    )
    newest = set(candidates[:keep]) if source_audit is None else set()
    if source_audit is not None or include_retired_artifacts:
        retained_paths = list(generations.iterdir()) + list((root / 'backups').glob('*')) + list(root.glob('deploy-*.stage'))
        if any(p.is_symlink() for p in retained_paths):
            raise RuntimeError('Symlinked retained artifact; refusing cleanup')
        candidates.extend(p for p in (root / 'backups').glob('Aglit AI-deploy-*.app')
                          if p.is_dir() and not p.is_symlink())
        candidates.extend(p for p in root.glob('deploy-*.stage')
                          if p.is_dir() and not p.is_symlink())
    results = []
    for candidate in candidates:
        reason = None
        direct_app = candidate.parent == root / 'backups'
        app = candidate if direct_app else candidate / 'Aglit AI.app'
        if source_audit is not None:
            # Promotion moves the bundle out of its stage directory. An empty
            # stage has no retained source to audit; malformed nonempty stages
            # must still fail the bundle audit below.
            if candidate.parent == root and candidate.name.endswith('.stage') and not any(candidate.iterdir()):
                continue
            findings = set(source_audit(app)['findings'])
            blocking = sorted(
                findings - {'first_party_source_map', 'first_party_typescript_source'}
            )
            if blocking:
                raise RuntimeError(
                    'Unreadable or unsafe retained bundle '
                    f'{candidate.name}: {", ".join(blocking)}; refusing demo cleanup'
                )
            if not findings:
                continue
        if candidate in newest:
            reason = "newest-generation"
        elif now - candidate.stat().st_mtime < min_age_seconds:
            reason = "recent-generation"
        elif references_path(markers, candidate):
            reason = "current-marker"
        elif references_path(references, candidate):
            reason = "live-process-or-open-file"
        elif references_path(links, candidate):
            reason = "persistent-session-symlink"
        elif not direct_app and set(p.name for p in candidate.iterdir()) != {"Aglit AI.app"}:
            reason = "unexpected-generation-content"
        elif app.is_symlink():
            reason = "symlinked-application"
        elif contains_release_artifacts(candidate):
            reason = "release-artifacts-need-preservation"
        elif contains_session_data(candidate):
            reason = "embedded-session-data-needs-migration"
        if reason is None and apply:
            # Inventory again immediately before each destructive operation. Never signal
            # processes or change session pins to make a generation eligible.
            if not during_deploy and list(root.glob(".guest-deploy-lock-*")):
                raise RuntimeError("A deployment started; stopping cleanup")
            if references_path(current_references(root), candidate):
                reason = "current-marker-recheck"
            elif references_path(get_references(), candidate):
                reason = "live-reference-recheck"
            else:
                shutil.rmtree(candidate)
        record = {"generation": candidate.name,
                  "action": "keep" if reason else ("removed" if apply else "would-remove")}
        if reason:
            record["reason"] = reason
        results.append(record)
        print(json.dumps(record), flush=True)
    return results


def atomic_write(path, content):
    if path.is_symlink() or path.parent.resolve() != path.parent:
        raise RuntimeError("Retention files must not contain symlink ancestors")
    temporary = path.with_name(path.name + "." + str(os.getpid()) + ".tmp")
    try:
        with temporary.open("xb") as output:
            os.chmod(temporary, 0o600)
            output.write(content)
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def install_schedule(root, source, *, keep=1, interval=900, launch_agents=None,
                     python_executable=None, run=subprocess.run):
    """Persist the guarded collector independently of disposable app generations."""
    root = Path(root).absolute()
    if keep < 1 or interval < 60 or root.resolve() != root:
        raise ValueError("Invalid retention schedule")
    current_references(root)
    compile(source, "<retention-collector>", "exec")
    directory = root / "retention"
    launch_agents = Path(launch_agents or Path.home() / "Library/LaunchAgents").absolute()
    for path in (directory, launch_agents):
        if path.resolve() != path:
            raise RuntimeError("Retention directories must not contain symlink ancestors")
        path.mkdir(parents=True, exist_ok=True)
    collector = directory / "collector.py"
    label = "ai.aglit.deploy-retention-" + hashlib.sha256(str(root).encode()).hexdigest()[:12]
    plist = launch_agents / (label + ".plist")
    document = {
        "Label": label,
        "ProgramArguments": [python_executable or sys.executable, str(collector),
                             "--deploy-root", str(root), "--apply", "--keep", str(keep),
                             "--include-retired-artifacts", "--scheduled"],
        "RunAtLoad": True,
        "StartInterval": interval,
        "Nice": 15,
        # The collector atomically replaces a bounded last-run journal.
        "StandardOutPath": "/dev/null",
        "StandardErrorPath": "/dev/null",
    }
    for path in (collector, plist):
        if path.is_symlink():
            raise RuntimeError("Retention files must not be symlinks")
    previous = {path: path.read_bytes() if path.exists() else None
                for path in (collector, plist)}
    service = "gui/" + str(os.getuid()) + "/" + label
    result = run(["/bin/launchctl", "bootout", service],
                 capture_output=True, text=True, timeout=20)
    absent = ("Could not find" in result.stderr
              or (result.returncode == 3 and "No such process" in result.stderr))
    if result.returncode and not absent:
        raise RuntimeError("Could not replace retention service: " + result.stderr.strip())
    bootstrap = ["/bin/launchctl", "bootstrap", "gui/" + str(os.getuid()), str(plist)]
    try:
        atomic_write(collector, source)
        atomic_write(plist, plistlib.dumps(document))
        run(bootstrap, capture_output=True, text=True, check=True, timeout=20)
    except Exception:
        # A failed update must not strand an existing collector without a job.
        for path, content in previous.items():
            if content is None:
                path.unlink(missing_ok=True)
            else:
                atomic_write(path, content)
        if result.returncode == 0 and previous[plist] is not None:
            run(bootstrap, capture_output=True, text=True, check=True, timeout=20)
        raise
    return {"label": label, "plist": str(plist), "collector": str(collector),
            "intervalSeconds": interval}


def scheduled_collection(root, collect):
    """Keep each launch bounded and leave inspectable success/failure evidence."""
    record = {"observedAt": time.time(), "status": "failed"}
    try:
        with contextlib.redirect_stdout(io.StringIO()):
            results = collect()
        record.update(status="succeeded", results=results[:1000],
                      omittedResults=max(0, len(results) - 1000))
        return results
    except Exception as error:
        record["error"] = str(error)[:1024]
        raise
    finally:
        atomic_write(Path(root) / "retention/last-run.json",
                     json.dumps(record).encode())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--deploy-root", default="/Applications/.aglit-deploys")
    parser.add_argument("--record-current-app", help="Record an already verified promotion without pruning")
    parser.add_argument("--slug", help="Guest marker slug for --record-current-app")
    parser.add_argument("--promotion-status-base64", help="Verified supervisor status for marker reconciliation")
    parser.add_argument("--expected-active-id", help="Exact requested generation for marker reconciliation")
    parser.add_argument("--apply", action="store_true", help="Delete eligible bundles; default is dry run")
    parser.add_argument("--keep", type=int, default=1)
    parser.add_argument("--min-age-seconds", type=int, default=3600)
    parser.add_argument("--demo-source-audit-base64")
    parser.add_argument("--include-retired-artifacts", action="store_true",
                        help="Also collect known retired backups and stage bundles with the same safety checks")
    parser.add_argument("--install-schedule-source-base64",
                        help="Install this collector as recurring user maintenance without promoting an app")
    parser.add_argument("--scheduled", action="store_true",
                        help="Write bounded last-run evidence for the recurring collector")
    parser.add_argument(
        "--during-deploy",
        action="store_true",
        help="Allow collection while the guest deploy lock is held (pre-stage reclaim only)",
    )
    args = parser.parse_args()
    if args.promotion_status_base64 or args.expected_active_id:
        if (not args.record_current_app or not args.promotion_status_base64
                or not args.expected_active_id):
            parser.error("Promotion receipt and expected ID require --record-current-app and each other")
    # flock is crash-safe and separate from the scheduler's coalescing lock.
    root = Path(args.deploy_root).absolute()
    if root.resolve() != root or root.is_symlink():
        raise RuntimeError("Deploy root must not be a symlink")
    if args.install_schedule_source_base64:
        if (args.apply or args.scheduled or args.record_current_app or args.slug
                or args.during_deploy or args.demo_source_audit_base64 or args.include_retired_artifacts):
            parser.error("Schedule installation cannot also prune or record a promotion")
        print(json.dumps(install_schedule(root, base64.b64decode(
            args.install_schedule_source_base64, validate=True), keep=args.keep)))
        return
    if args.scheduled:
        if not args.apply or args.record_current_app or args.during_deploy or args.demo_source_audit_base64:
            parser.error("--scheduled requires guarded collection with --apply")
        def collect():
            with (root / ".generation-retention.lock").open("a") as lock:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                return prune(root, apply=True, keep=args.keep, min_age_seconds=args.min_age_seconds,
                             include_retired_artifacts=args.include_retired_artifacts)
        scheduled_collection(root, collect)
        return
    with (root / ".generation-retention.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if args.record_current_app:
            if not args.slug or args.apply or args.during_deploy or args.demo_source_audit_base64 or args.include_retired_artifacts:
                parser.error("--record-current-app requires --slug and cannot prune")
            status = (json.loads(base64.b64decode(args.promotion_status_base64, validate=True))
                      if args.promotion_status_base64 else None)
            record_current(root, args.slug, args.record_current_app,
                           promotion_status=status, expected_active_id=args.expected_active_id)
            return
        source_audit = None
        if args.demo_source_audit_base64:
            namespace = {'__name__': 'managed_demo_isolation'}
            exec(compile(base64.b64decode(args.demo_source_audit_base64), '<demo-audit>', 'exec'), namespace)
            source_audit = namespace['audit_bundle']
        results = prune(root, apply=args.apply, keep=args.keep, min_age_seconds=args.min_age_seconds,
                        source_audit=source_audit, during_deploy=args.during_deploy,
                        include_retired_artifacts=args.include_retired_artifacts)
        if source_audit is not None and any(record['action'] != 'removed' for record in results):
            raise SystemExit('Demo isolation pending: retained source bundle still has protected references or is too recent')


if __name__ == "__main__":
    main()
