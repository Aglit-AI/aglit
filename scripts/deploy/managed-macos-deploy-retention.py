#!/usr/bin/env python3
"""Collect unused app bundles, never session data or live executable dependencies."""

import argparse
import base64
import contextlib
import ctypes
import fcntl
import hashlib
import io
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time
import urllib.request
import urllib.parse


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


def signed_bundle_identity(app):
    subprocess.run(['/usr/bin/codesign', '--verify', '--deep', '--strict', str(app)],
                   capture_output=True, text=True, check=True, timeout=120)
    result = subprocess.run(['/usr/bin/codesign', '-d', '--verbose=4', str(app)],
                            capture_output=True, text=True, check=True, timeout=30)
    fields = dict(line.split('=', 1) for line in result.stderr.splitlines() if '=' in line)
    if fields.get('TeamIdentifier') != '8DVJD3J343' or not fields.get('CDHash'):
        raise RuntimeError('Recovery payload does not have the managed signing identity')
    return {'cdHash': fields['CDHash'], 'archiveSha256': file_digest(
        app / 'Contents/Resources/app.asar')}


def controller_bundle_identity(app):
    """Bind a signed controller copy to its actual owner, service and worker bytes."""
    app = Path(app)
    archive = app / 'Contents/Resources/app.asar'
    if (not app.is_absolute() or app.resolve() != app or archive.resolve() != archive
            or not archive.is_file() or archive.stat().st_size == 0):
        raise RuntimeError('Controller source archive is missing or symlinked')
    identity = signed_bundle_identity(app)
    roots = [app / 'Contents/Resources' / name / 'dist-electron/desktop-app'
             for name in ('app.asar.unpacked', 'app')]
    artifact_root = next((p for p in roots if (p / 'build-info.json').is_file()), None)
    if artifact_root is None:
        raise RuntimeError('Controller source manifest is unavailable')
    manifest = artifact_root / 'build-info.json'
    if manifest.resolve() != manifest:
        raise RuntimeError('Controller manifest must not contain symlink ancestors')
    build = json.loads(manifest.read_bytes())
    if (not build.get('buildId') or not build.get('fingerprint')
            or not re.fullmatch(r'[0-9a-f]{40}', str(build.get('gitCommit', '')))
            or build.get('dirty') is not False or not isinstance(build.get('files'), list)):
        raise RuntimeError('Controller source manifest is incomplete or dirty')
    for name in ('electron/runtime-supervisor.js', 'electron/runtime-generation-supervisor.js',
                 'api/src/services/core/sqlite-storage-worker.cjs',
                 'api/src/services/core/sqlite-task-list-index.cjs'):
        entries = [entry for entry in build['files']
                   if isinstance(entry, dict) and entry.get('path') == name]
        artifact = artifact_root / name
        if (len(entries) != 1 or artifact.resolve() != artifact or not artifact.is_file()
                or file_digest(artifact) != entries[0].get('sha256')):
            raise RuntimeError('Controller artifact manifest mismatch: ' + name)
    return {**identity, 'manifestSha256': file_digest(manifest)}


def clone_source_bytes(path, maximum):
    """Read the same reviewed helper source without following a replacement."""
    path = Path(path).absolute()
    before = path.lstat()
    if (path.resolve() != path or not stat.S_ISREG(before.st_mode)
            or before.st_uid != os.getuid() or before.st_nlink != 1
            or before.st_mode & 0o022 or not 0 < before.st_size <= maximum):
        raise RuntimeError('Original private native clone source required')
    stamp = lambda value: (value.st_dev, value.st_ino, value.st_mode, value.st_uid,
                           value.st_nlink, value.st_size, value.st_mtime_ns, value.st_ctime_ns)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd, 'rb') as stream:
        if stamp(os.fstat(stream.fileno())) != stamp(before):
            raise RuntimeError('Native clone source changed before read')
        data = stream.read(maximum + 1)
        if (len(data) != before.st_size or stamp(os.fstat(stream.fileno())) != stamp(before)
                or stamp(path.lstat()) != stamp(before)):
            raise RuntimeError('Native clone source changed during read')
    return data


def native_app_cloner():
    # Inline deployment and the persistent collector receive this same helper
    # inside their source bundle. Direct repository execution uses its sibling.
    clone = globals().get('_native_clone_app')
    if clone is None:
        helper = Path(__file__).absolute().with_name('clone-controller-app.py')
        namespace = {'__name__': 'aglit_native_controller_clone'}
        exec(compile(clone_source_bytes(helper, 65536), str(helper), 'exec'), namespace)
        clone = namespace['clone_app']
        globals()['_native_clone_app'] = clone
    return clone


def bundle_retention_source():
    """Keep native recovery cloning available after disposable source retirement."""
    source = Path(__file__).absolute()
    helper = clone_source_bytes(source.with_name('clone-controller-app.py'), 65536)
    collector = clone_source_bytes(source, 1024 * 1024)
    compile(helper, '<native-controller-clone>', 'exec')
    marker = b'\nif __name__ == "__main__":\n'
    if collector.count(marker) != 1:
        raise RuntimeError('Original collector entrypoint required')
    prefix = (b"\n_native_clone_namespace = {'__name__': 'aglit_native_controller_clone'}\n"
              b"exec(compile(base64.b64decode('" + base64.b64encode(helper)
              + b"'), '<native-controller-clone>', 'exec'), _native_clone_namespace)\n"
              b"_native_clone_app = _native_clone_namespace['clone_app']\n")
    bundled = collector.replace(marker, prefix + marker)
    compile(bundled, '<bundled-retention-collector>', 'exec')
    return bundled


def clone_controller_bundle(source, destination):
    # COPYFILE_CLONE_FORCE rejects unavailable cloning instead of allocating a
    # full private app. The outer recovery writer still verifies both seals.
    clone = native_app_cloner()
    destination = Path(destination).absolute()
    if destination.parent.resolve() != destination.parent or os.path.lexists(destination):
        raise RuntimeError('Separate canonical recovery output required')
    with tempfile.TemporaryDirectory(prefix='.native-clone-', dir=destination.parent) as directory:
        staged = Path(directory) / 'Aglit AI.app'
        clone(Path(source).absolute(), staged)
        rename = ctypes.CDLL('/usr/lib/libSystem.B.dylib', use_errno=True).renamex_np
        rename.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint]
        rename.restype = ctypes.c_int
        # Darwin sys/stdio.h: RENAME_EXCL, never replace a peer output.
        if rename(os.fsencode(staged), os.fsencode(destination), 0x00000004):
            raise OSError(ctypes.get_errno(), 'Exclusive native recovery publication failed')


def prepare_controller_payload(root, source, *, verify=controller_bundle_identity,
                               copy=clone_controller_bundle):
    """Prepare an immutable controller owner outside disposable serving generations.

    Caller holds the retention lock. This never restarts an owner, changes a launcher,
    clears sessions/approvals, removes source generations or finalizes cleanup.
    """
    root, source = Path(root).absolute(), Path(source)
    if root.resolve() != root or source.resolve() != source or not source.is_dir():
        raise RuntimeError('Controller payload requires canonical source and storage')
    if contains_session_data(source):
        raise RuntimeError('Controller source contains session data; refusing runtime copy')
    identity = verify(source)
    digest = identity.get('manifestSha256', '')
    if not re.fullmatch(r'[0-9a-f]{64}', digest):
        raise RuntimeError('Controller manifest identity is invalid')
    directory = root / 'controllers' / digest
    if directory.resolve() != directory:
        raise RuntimeError('Controller storage must not contain symlink ancestors')
    directory.parent.mkdir(parents=True, exist_ok=True)
    destination = directory / 'Aglit AI.app'
    if directory.exists():
        if verify(destination) != identity or verify(source) != identity:
            raise RuntimeError('Existing controller payload differs from verified source')
        return str(destination)
    temporary = directory.with_name('.copy-' + digest + '-' + str(os.getpid()))
    if temporary.exists() or temporary.is_symlink():
        raise RuntimeError('Controller copy already exists; inspect before retrying')
    temporary.mkdir()
    try:
        copied = temporary / 'Aglit AI.app'
        copy(source, copied)
        if verify(copied) != identity or verify(source) != identity:
            raise RuntimeError('Controller payload changed during copy')
        os.rename(temporary, directory)
    finally:
        if temporary.exists():
            shutil.rmtree(temporary)
    return str(destination)


def read_supervisor_status(port):
    config = json.loads((Path.home() / 'Library/Application Support/Aglit AI/ipc/sdk-ipc.json').read_text())
    token = config.get('token')
    base = config.get('httpBaseUrl') or ''
    parsed = urllib.parse.urlparse(base)
    if (not token or parsed.scheme != 'http'
            or parsed.hostname not in ('127.0.0.1', 'localhost', '::1')
            or parsed.username or parsed.password or parsed.query or parsed.fragment):
        raise RuntimeError('Local authenticated supervisor transport is unavailable')
    request = urllib.request.Request(urllib.parse.urljoin(base, '__aglit/deploy/status'),
                                    headers={'x-aglit-sdk-authorization': token})
    with urllib.request.urlopen(request, timeout=15) as response:
        return json.load(response)


def recover_stale_markers(root, slug, app_path, status, expected_id, *,
                          get_status, verify=signed_bundle_identity):
    """Record authenticated current metadata; never allocate a cold rollback app."""
    root, app_path = Path(root).absolute(), Path(app_path)
    if root.resolve() != root or not re.fullmatch(r'[A-Za-z0-9._-]+', slug):
        raise RuntimeError('Current handoff requires canonical storage and marker scope')
    originals = {root / group / (slug + '.app-path'):
                 marker_snapshot(root / group / (slug + '.app-path'))
                 for group in ('current', 'rollback')}
    return authenticated_current_handoff(root, slug, app_path, status, expected_id,
                                         get_status=get_status, verify=verify,
                                         originals=originals)


def authenticated_current_handoff(root, slug, app_path, status, expected_id, *,
                                  get_status, verify, originals, source_guard=lambda: None):
    """Preserve signed current/delta input; settle only original restart metadata."""
    root, app_path = Path(root).absolute(), Path(app_path)
    if (root.resolve() != root or not re.fullmatch(r'[A-Za-z0-9._-]+', slug)
            or immutable_generation_id(root, app_path) != expected_id
            or app_path.resolve() != app_path):
        raise RuntimeError('Current handoff requires the exact canonical immutable active app')
    verified_cleanup(status, expected_id, app_path)
    source_guard()
    identity = verify(app_path)
    def fresh_status():
        source_guard()
        value = get_status()
        if verify(app_path) != identity:
            raise RuntimeError('Signed current source changed during metadata handoff')
        return value
    record_current(root, slug, app_path, promotion_status=status,
                   expected_active_id=expected_id, get_status=fresh_status,
                   expected_marker_snapshots=originals)
    return str(app_path)



def repair_missing_rollback(root, slug, status, expected_id, *,
                            get_status, verify=signed_bundle_identity):
    """Replace an absent legacy rollback selection with authenticated current metadata."""
    root = Path(root).absolute()
    if root.resolve() != root or not re.fullmatch(r'[A-Za-z0-9._-]+', slug):
        raise RuntimeError('Rollback repair requires canonical storage and marker scope')
    rollback = root / 'rollback' / (slug + '.app-path')
    original = marker_snapshot(rollback)
    if original is None:
        raise RuntimeError('Rollback repair requires an existing regular marker')
    missing = Path(original[1].decode().strip())
    missing_id = immutable_generation_id(root, missing)
    if not missing_id:
        raise RuntimeError('Rollback payload is not an immutable managed generation')
    def assert_missing():
        if (missing.parent.exists() or missing.parent.is_symlink()
                or missing.parent.parent.resolve() != missing.parent.parent):
            raise RuntimeError('Rollback payload is not an entirely disappeared immutable generation')
    assert_missing()
    supervisor = (status or {}).get('supervisor') or {}
    generations = supervisor.get('generations') or {}
    active = generations.get(expected_id) or {}
    app = Path(active.get('appPath') or '')
    current = root / 'current' / (slug + '.app-path')
    return authenticated_current_handoff(root, slug, app, status, expected_id,
                                         get_status=get_status, verify=verify,
                                         originals={current: marker_snapshot(current), rollback: original},
                                         source_guard=assert_missing)



def record_routed_current(root, slug, app_path, expected_id, *, get_status,
                          prepare=prepare_controller_payload):
    """Persist a routed launch without waiting for health or retirement maintenance."""
    root, app = Path(root).absolute(), Path(app_path)
    if (root.resolve() != root or not re.fullmatch(r'[A-Za-z0-9._-]+', slug)
            or immutable_generation_id(root, app) != expected_id or app.resolve() != app):
        raise RuntimeError('Routed selection requires canonical generation and marker scope')
    current = root / 'current' / (slug + '.app-path')
    rollback = root / 'rollback' / (slug + '.app-path')
    for marker in (current, rollback):
        if marker.is_symlink() or marker.parent.resolve() != marker.parent:
            raise RuntimeError('Routed markers must not contain symlinks')
        marker.parent.mkdir(parents=True, exist_ok=True)
    original = current.read_bytes() if current.exists() else None
    def assert_routed():
        status = get_status().get('supervisor') or {}
        active = (status.get('generations') or {}).get(expected_id) or {}
        if (status.get('activeGenerationId') != expected_id or active.get('appPath') != str(app)
                or active.get('status') in ('stopped', 'failed')):
            raise RuntimeError('Requested generation is not the actual routed launch')
        if (current.read_bytes() if current.exists() else None) != original:
            raise RuntimeError('Current restart marker changed during launch recording')
    assert_routed()
    previous = Path(original.decode().strip()) if original else app
    if previous != app and not immutable_generation_id(root, previous):
        raise RuntimeError('Previous restart selection is not an immutable managed generation')
    # Stable restart custody must use the routed current version, never the prior app.
    # Existing rollback markers remain protected until authenticated completed promotion.
    restart = prepare(root, app)
    assert_routed()
    atomic_write(current, (str(app) + '\n').encode())
    return str(restart)


def reconcile_missing_legacy_markers(root, slug, status, expected_id, *,
                                     get_status, verify=signed_bundle_identity):
    """Settle absent historical selections without retaining a cold app copy."""
    root = Path(root).absolute()
    if root.resolve() != root or not re.fullmatch(r'[A-Za-z0-9._-]+', slug):
        raise RuntimeError('Legacy reconciliation requires canonical marker scope')
    active = (status.get('supervisor') or {}).get('generations', {}).get(expected_id) or {}
    app = Path(active.get('appPath') or '')
    originals, absent = {}, []
    for group in ('current', 'rollback'):
        marker = root / group / (slug + '.app-path')
        original = marker_snapshot(marker)
        if original is None:
            raise RuntimeError('Legacy reconciliation requires existing regular markers')
        originals[marker] = original
        payload = Path(original[1].decode().strip())
        if payload.exists():
            if group == 'current' and payload != app:
                raise RuntimeError('Legacy current selection still exists; use normal promotion')
            if group == 'rollback':
                validate_rollback_payload(root, marker, app, set())
            continue
        if (not immutable_generation_id(root, payload) or payload.parent.exists()
                or payload.parent.is_symlink() or payload.parent.parent.resolve() != payload.parent.parent):
            raise RuntimeError('Legacy payload is not an entirely absent immutable generation')
        absent.append(payload)
    def assert_missing():
        if any(payload.exists() or payload.parent.exists() or payload.parent.is_symlink()
               for payload in absent):
            raise RuntimeError('Legacy payload reappeared during reconciliation')
    return authenticated_current_handoff(root, slug, app, status, expected_id,
                                         get_status=get_status, verify=verify,
                                         originals=originals, source_guard=assert_missing)



def validate_rollback_payload(root, rollback, app_path, retired_ids):
    if not rollback.is_file() or rollback.is_symlink():
        raise RuntimeError("Independent verified rollback marker is missing or invalid")
    payload = Path(rollback.read_text().strip())
    generation_id = immutable_generation_id(root, payload)
    archive = payload / "Contents/Resources/app.asar"
    recovery_root = root / 'recovery'
    if payload.parent.parent == recovery_root and GENERATION.fullmatch(payload.parent.name):
        receipt = payload.parent / 'receipt.json'
        if (payload.name != 'Aglit AI.app' or payload.resolve() != payload
                or receipt.is_symlink() or not receipt.is_file()):
            raise RuntimeError('Independent recovery payload is invalid')
        saved = json.loads(receipt.read_text())
        identity = signed_bundle_identity(payload)
        if (saved.get('generationId') != payload.parent.name
                or any(saved.get(key) != value for key, value in identity.items())):
            raise RuntimeError('Independent recovery payload failed verification')
        return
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


def marker_snapshot(marker):
    """Bind an original private marker before a compare-bound metadata transition."""
    if marker.parent.resolve() != marker.parent:
        raise RuntimeError('Deployment marker parent must remain canonical')
    try:
        before = marker.lstat()
    except FileNotFoundError:
        return None
    if (not stat.S_ISREG(before.st_mode) or before.st_uid != os.getuid()
            or before.st_nlink != 1 or before.st_mode & 0o022
            or not 0 < before.st_size <= 65536):
        raise RuntimeError('Original private deployment marker required')
    stamp = lambda value: (value.st_dev, value.st_ino, value.st_mode, value.st_uid,
                           value.st_nlink, value.st_size, value.st_mtime_ns, value.st_ctime_ns)
    fd = os.open(marker, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd, 'rb') as stream:
        raw = stream.read(65537)
        if (stamp(os.fstat(stream.fileno())) != stamp(before)
                or stamp(marker.lstat()) != stamp(before) or len(raw) != before.st_size):
            raise RuntimeError('Deployment marker changed during read')
    return stamp(before), raw


def assert_marker_snapshot(marker, original):
    if marker_snapshot(marker) != original:
        raise RuntimeError('Deployment marker changed during recording')


def record_current(root, slug, app_path, *, promotion_status=None, expected_active_id=None,
                   get_status=None, expected_marker_snapshots=None):
    """Record current only; authenticated complete promotion releases old rollback metadata."""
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
    authenticated = promotion_status is not None or expected_active_id is not None
    if authenticated:
        verified_cleanup(promotion_status, expected_active_id, app_path)
        if not callable(get_status):
            raise RuntimeError('Fresh authenticated supervisor read required')
    current = root / "current"
    if current.is_symlink() or current.resolve() != current:
        raise RuntimeError("Current marker directory must not contain symlink ancestors")
    current.mkdir(parents=True, exist_ok=True)
    marker = current / (slug + ".app-path")
    rollback_directory = root / "rollback"
    if rollback_directory.is_symlink() or rollback_directory.resolve() != rollback_directory:
        raise RuntimeError("Rollback marker directory must not contain symlink ancestors")
    rollback_directory.mkdir(exist_ok=True)
    rollback = rollback_directory / (slug + ".app-path")
    if marker.is_symlink() or rollback.is_symlink():
        raise RuntimeError("Deployment markers must not be symlinks")
    originals = {path: marker_snapshot(path) for path in (marker, rollback)}
    if expected_marker_snapshots is not None and originals != expected_marker_snapshots:
        raise RuntimeError('Original repair markers changed before authenticated current recording')

    def assert_current():
        fresh = get_status()
        verified_cleanup(fresh, expected_active_id, app_path)
        health = fresh['supervisor']['generations'][expected_active_id].get('lastHealth') or {}
        if any(health.get(key) is not True for key in ('ok', 'mainOk', 'remoteOk')):
            raise RuntimeError('Current generation is no longer healthy')

    if authenticated:
        assert_current()
    for path, original in originals.items():
        assert_marker_snapshot(path, original)
    atomic_write(marker, (str(app_path) + "\n").encode())
    committed = marker_snapshot(marker)
    # Commit current first. An interruption or changed owner leaves the original
    # rollback marker protected; retry can finish the exact metadata-only release.
    # Recording without an authenticated completed promotion never releases it.
    if authenticated and originals[rollback] is not None:
        assert_current()
        assert_marker_snapshot(marker, committed)
        assert_marker_snapshot(rollback, originals[rollback])
        rollback.unlink()
        directory_fd = os.open(rollback_directory, os.O_RDONLY)
        try:
            os.fsync(directory_fd)
        finally:
            os.close(directory_fd)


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
    # A deliberately paused controller still needs its selected restart payload.
    launcher = Path.home() / 'Library/LaunchAgents/ai.aglit.desktop.managed.plist'
    if launcher.exists() or launcher.is_symlink():
        if launcher.is_symlink() or launcher.resolve() != launcher:
            raise RuntimeError('Controller launcher must not contain symlink ancestors')
        configuration = plistlib.loads(launcher.read_bytes())
        arguments = configuration.get('ProgramArguments') if isinstance(configuration, dict) else None
        if (not isinstance(arguments, list) or not arguments
                or not isinstance(arguments[0], str)):
            raise RuntimeError('Controller launcher has no selected executable')
        selected = Path(arguments[0])
        if (not selected.is_absolute() or selected.parts[-3:] != ('Contents', 'MacOS', 'Aglit AI')
                or selected.resolve() != selected or not selected.is_file()):
            raise RuntimeError('Controller launcher selected executable is invalid or symlinked')
        app = selected.parents[2]
        if app.is_relative_to(root):
            relative = app.relative_to(root).parts
            known = (
                len(relative) == 3 and relative[2] == 'Aglit AI.app'
                and ((relative[0] == 'generations' and GENERATION.fullmatch(relative[1]))
                     or (relative[0] == 'controllers' and re.fullmatch(r'[0-9a-f]{64}', relative[1])))
            ) or (
                len(relative) == 2 and relative[0] == 'backups'
                and relative[1].startswith('Aglit AI-') and relative[1].endswith('.app')
                and GENERATION.fullmatch(relative[1][len('Aglit AI-'):-len('.app')])
            ) or (
                len(relative) == 2 and relative[1] == 'Aglit AI.app'
                and relative[0].endswith('.stage') and GENERATION.fullmatch(relative[0][:-len('.stage')])
            )
            if not known:
                raise RuntimeError('Controller launcher selects an unknown managed bundle')
        elif app.name != 'Aglit AI.app':
            raise RuntimeError('Controller launcher selects an invalid canonical bundle')
        archive = app / 'Contents/Resources/app.asar'
        if (archive.resolve() != archive or not archive.is_file() or archive.stat().st_size == 0):
            raise RuntimeError('Controller launcher selected archive is missing, empty or symlinked')
        # Protect exactly the restart bundle, including legacy generations/backups
        # when a genuine pause leaves no process inventory. Never protect the root.
        values.append(str(selected))
    return "\n".join(values)


def references_path(references, candidate):
    # A slash boundary prevents deploy-1 from matching deploy-10. lsof -Fpn
    # prefixes exact cwd/directory paths with n; those handles protect the root too.
    lines = references.splitlines()
    return (str(candidate) + "/" in references or str(candidate) in lines
            or "n" + str(candidate) in lines)


def recovery_receipt(root, candidate):
    """Recognize one signed current-version recovery app; preserve its audit receipt."""
    if (candidate.parent != root / 'recovery' or not GENERATION.fullmatch(candidate.name)
            or candidate.resolve() != candidate or candidate.is_symlink()
            or {p.name for p in candidate.iterdir()} != {'Aglit AI.app', 'receipt.json'}):
        raise RuntimeError('Unrecognized recovery layout')
    app = candidate / 'Aglit AI.app'
    if app.resolve() != app or not app.is_dir() or app.is_symlink():
        raise RuntimeError('Unrecognized recovery app')
    original = marker_snapshot(candidate / 'receipt.json')
    if original is None:
        raise RuntimeError('Recovery receipt is missing')
    saved = json.loads(original[1])
    required = {'generationId', 'sourceAppPath', 'cdHash', 'archiveSha256'}
    optional = {'sourceGenerationId', 'replacedRollbackGenerationId', 'legacyMarkerReconciliation'}
    if (not isinstance(saved, dict) or not required.issubset(saved)
            or set(saved) - required - optional or saved['generationId'] != candidate.name
            or not isinstance(saved['sourceAppPath'], str)
            or immutable_generation_id(root, Path(saved['sourceAppPath'])) != candidate.name
            or not isinstance(saved['cdHash'], str)
            or not re.fullmatch(r'[0-9a-fA-F]{40,64}', saved['cdHash'])
            or not isinstance(saved['archiveSha256'], str)
            or not re.fullmatch(r'[0-9a-f]{64}', saved['archiveSha256'])
            or any(not isinstance(saved[key], str) or not 0 < len(saved[key]) <= 256
                   or '\n' in saved[key] or '\r' in saved[key]
                   for key in ('sourceGenerationId', 'replacedRollbackGenerationId') if key in saved)
            or ('legacyMarkerReconciliation' in saved and saved['legacyMarkerReconciliation'] is not True)):
        raise RuntimeError('Unrecognized recovery receipt')
    identity = signed_bundle_identity(app)
    if any(saved[key] != value for key, value in identity.items()):
        raise RuntimeError('Recovery app differs from its signed receipt')
    assert_marker_snapshot(candidate / 'receipt.json', original)
    return original


MAINTENANCE_ID = re.compile(r'[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$')


def receipt_object(raw):
    def unique(items):
        value = {}
        for key, item in items:
            if key in value:
                raise RuntimeError('Duplicate maintenance control key')
            value[key] = item
        return value
    return json.loads(raw, object_pairs_hook=unique)


def controller_maintenance_receipt(root, app, *, verify=signed_bundle_identity):
    """Only the original producer's completed continuity can release previous.app."""
    operation = app.parent
    if (operation.parent != root / 'controller-maintenance'
            or not MAINTENANCE_ID.fullmatch(operation.name)
            or operation.resolve() != operation or operation.is_symlink()
            or operation.stat().st_uid != os.getuid() or operation.stat().st_mode & 0o077
            or app.name != 'previous.app' or app.resolve() != app
            or not app.is_dir() or app.is_symlink()):
        raise RuntimeError('Unknown original maintenance custody')
    names = sorted(p.name for p in operation.iterdir())
    if (len(names) > 64 or not {'previous.app', 'maintenance-receipt.json'}.issubset(names)
            or any(name not in {'previous.app', 'maintenance-receipt.json'}
                   and not re.fullmatch(r'adoption-attempt-[a-f0-9-]{36}\.json', name)
                   for name in names)):
        raise RuntimeError('Uncompleted or unknown maintenance payloads remain')
    controls = {operation / name: marker_snapshot(operation / name)
                for name in names if name != 'previous.app'}
    if any(value is None for value in controls.values()):
        raise RuntimeError('Original maintenance control missing')
    saved = receipt_object(controls[operation / 'maintenance-receipt.json'][1])
    required = {'success', 'mode', 'operationId', 'deviceId', 'ownerPid',
                'activeGenerationId', 'controllerRevision', 'receiptSha256',
                'controllerServiceSha256', 'ownerFingerprint', 'operationState',
                'runtimeContinuity', 'completedAt'}
    if (not isinstance(saved, dict) or set(saved) != required
            or saved['success'] is not True or saved['runtimeContinuity'] is not True
            or saved['operationId'] != operation.name or saved['mode'] not in ('install', 'resume')
            or saved['operationState'] not in ('idle', 'active')
            or isinstance(saved['ownerPid'], bool) or not isinstance(saved['ownerPid'], int)
            or saved['ownerPid'] <= 1
            or not isinstance(saved['deviceId'], str) or not re.fullmatch(r'[a-f0-9]{16}', saved['deviceId'])
            or not isinstance(saved['activeGenerationId'], str)
            or not re.fullmatch(r'[A-Za-z0-9_-]{1,256}', saved['activeGenerationId'])
            or not isinstance(saved['completedAt'], str)
            or not re.fullmatch(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z', saved['completedAt'])
            or not isinstance(saved['controllerRevision'], str)
            or not re.fullmatch(r'[a-f0-9]{40}', saved['controllerRevision'])
            or any(not isinstance(saved[key], str) or not re.fullmatch(r'[a-f0-9]{64}', saved[key])
                   for key in ('receiptSha256', 'controllerServiceSha256', 'ownerFingerprint'))):
        raise RuntimeError('Original successful maintenance receipt invalid')
    attempts = []
    attempt_keys = {'operationId', 'mode', 'deviceId', 'ownerPid', 'activeGenerationId',
                    'receiptSha256', 'startedAt', 'state', 'success', 'returnedAt'}
    for name, original in controls.items():
        if name.name == 'maintenance-receipt.json':
            continue
        # Older failed attempts are retained audit bytes, not perpetual input ownership.
        try:
            attempt = receipt_object(original[1])
        except (ValueError, RuntimeError):
            continue
        if (isinstance(attempt, dict) and set(attempt) == attempt_keys
                and attempt.get('state') == 'native-returned' and attempt.get('success') is True
                and all(attempt.get(key) == saved[key] for key in
                        ('operationId', 'mode', 'deviceId', 'ownerPid', 'activeGenerationId', 'receiptSha256'))
                and all(not isinstance(attempt[key], bool) and isinstance(attempt[key], int)
                        and attempt[key] > 0 for key in ('startedAt', 'returnedAt'))
                and attempt['startedAt'] <= attempt['returnedAt']):
            attempts.append(attempt)
    if len(attempts) != 1:
        raise RuntimeError('Original native-returned maintenance outcome missing or ambiguous')
    roots = [app / 'Contents/Resources' / name / 'dist-electron/desktop-app'
             for name in ('app.asar.unpacked', 'app')]
    manifests = [p / 'build-info.json' for p in roots if (p / 'build-info.json').is_file()]
    if len(manifests) != 1:
        raise RuntimeError('Retained original baseline manifest ambiguous')
    raw = clone_source_bytes(manifests[0], 16 * 1024**2)
    build = receipt_object(raw)
    if (build.get('fingerprint') != saved['ownerFingerprint'] or build.get('dirty') is not False
            or not re.fullmatch(r'[a-f0-9]{40}', str(build.get('gitCommit', '')))):
        raise RuntimeError('Retained previous app differs from original loaded baseline')
    original_app = app.lstat()
    stamp = lambda value: (value.st_dev, value.st_ino, value.st_mode, value.st_uid,
                           value.st_gid, value.st_nlink, value.st_size, value.st_mtime_ns,
                           value.st_ctime_ns, value.st_flags)
    identity = verify(app)
    if stamp(app.lstat()) != stamp(original_app):
        raise RuntimeError('Original maintenance app changed while verifying')
    for file, original in controls.items():
        assert_marker_snapshot(file, original)
    if names != sorted(p.name for p in operation.iterdir()):
        raise RuntimeError('Original maintenance operation changed')
    return {'controls': controls, 'identity': identity, 'manifestSha256': hashlib.sha256(raw).hexdigest(),
            'appIdentity': stamp(original_app)}


def controller_maintenance_candidates(root):
    directory = root / 'controller-maintenance'
    if not directory.exists() and not directory.is_symlink():
        return []
    if (directory.resolve() != directory or directory.is_symlink() or not directory.is_dir()
            or directory.stat().st_uid != os.getuid() or directory.stat().st_mode & 0o022):
        raise RuntimeError('Unknown maintenance storage protected')
    operations = list(directory.iterdir())
    if len(operations) > 1024:
        raise RuntimeError('Maintenance namespace inspection bound exceeded')
    result = []
    for operation in operations:
        if (operation.is_symlink() or not operation.is_dir()
                or not MAINTENANCE_ID.fullmatch(operation.name)):
            raise RuntimeError('Unknown maintenance namespace entry protected')
        for name in ('previous.app', 'Aglit AI.app', 'candidate.app'):
            app = operation / name
            if app.exists() or app.is_symlink():
                result.append(app)
    return result


def closed_maintenance_native_scope(app):
    """Close inode aliases as well as names before retiring this terminal copy."""
    identities, pending = set(), [app]
    device = app.stat().st_dev
    while pending:
        entry = pending.pop()
        info = entry.lstat()
        if (info.st_dev != device or info.st_uid != os.getuid() or info.st_flags
                or not (stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode) or stat.S_ISLNK(info.st_mode))
                or not stat.S_ISDIR(info.st_mode) and info.st_nlink != 1):
            raise RuntimeError('Unknown native maintenance member protected')
        identities.add((info.st_dev, info.st_ino))
        if len(identities) > 50000:
            raise RuntimeError('Maintenance native inventory bound exceeded')
        if stat.S_ISDIR(info.st_mode):
            pending.extend(entry.iterdir())
    files = subprocess.run(['/usr/bin/sudo', '-n', '/usr/sbin/lsof', '-nP', '-FpfnDi'],
                           capture_output=True, check=True, timeout=60)
    if files.stderr or len(files.stdout) >= 64 * 1024**2:
        raise RuntimeError('Complete all-user native maintenance inventory unavailable')
    record = {}
    def check():
        if ((record.get('device'), record.get('inode')) in identities
                or any(name == str(app) or name.startswith(str(app) + '/')
                       for name in record.get('names', []))):
            raise RuntimeError('Live native maintenance inode/path protected')
    for line in files.stdout.decode('utf8', 'strict').splitlines():
        if line.startswith(('p', 'f')):
            check()
            record = {'names': []}
        elif line.startswith('D'):
            record['device'] = int(line[1:], 16)
        elif line.startswith('i'):
            record['inode'] = int(line[1:])
        elif line.startswith('n'):
            record.setdefault('names', []).append(line[1:])
    check()


def verified_serving_current(root, status, *, verify=controller_bundle_identity):
    """Bind completed process retirement to the actual signed serving build."""
    import math
    root = Path(root).absolute()
    supervisor = (status or {}).get('supervisor') or {}
    generation_id = supervisor.get('activeGenerationId')
    generation = (supervisor.get('generations') or {}).get(generation_id) or {}
    app = Path(generation.get('appPath') or '')
    if (root.resolve() != root or immutable_generation_id(root, app) != generation_id
            or app.resolve() != app):
        raise RuntimeError('Serving proof requires the exact canonical immutable active app')
    verified_cleanup(status, generation_id, app)
    health = generation.get('lastHealth') or {}
    proof = generation.get('deployServing') or {}
    verified_at = proof.get('verifiedAt')
    def health_is_fresh():
        # Same 10 second pinned health window as RuntimeGenerationSupervisor; checkedAt
        # is Date.now() epoch milliseconds. A fresh GET may carry an old probe.
        checked_at = health.get('checkedAt')
        return (not isinstance(checked_at, bool) and isinstance(checked_at, (int, float))
                and math.isfinite(checked_at) and checked_at > 0
                and 0 <= time.time() * 1000 - checked_at <= 10_000)
    if (not health_is_fresh() or generation.get('desktopCaptureReady') is not True
            or any(health.get(key) is not True for key in ('ok', 'mainOk', 'remoteOk'))
            or proof.get('generationId') != generation_id or proof.get('appPath') != str(app)
            or not all(isinstance(proof.get(key), str) and proof[key] for key in ('fingerprint', 'gitCommit'))
            or isinstance(verified_at, bool) or not isinstance(verified_at, (int, float))
            or not math.isfinite(verified_at) or verified_at <= 0):
        raise RuntimeError('Healthy current serving proof is incomplete')
    identity = verify(app)
    roots = [app / 'Contents/Resources' / name / 'dist-electron/desktop-app'
             for name in ('app.asar.unpacked', 'app')]
    manifest = next((path / 'build-info.json' for path in roots
                     if (path / 'build-info.json').is_file()), None)
    if manifest is None:
        raise RuntimeError('Current signed build manifest is unavailable')
    raw = clone_source_bytes(manifest, 16 * 1024**2)
    build = json.loads(raw)
    if (hashlib.sha256(raw).hexdigest() != identity.get('manifestSha256')
            or any(build.get(key) != proof[key] for key in ('fingerprint', 'gitCommit'))):
        raise RuntimeError('Current serving proof differs from admitted app build bytes')
    if not health_is_fresh():
        raise RuntimeError('Current health proof aged during signed build inspection')
    return {'generationId': generation_id, 'appPath': str(app),
            'fingerprint': proof['fingerprint'], 'gitCommit': proof['gitCommit'],
            'manifestSha256': identity['manifestSha256']}


def finalize_completed_current_markers(root, *, get_status, verify=controller_bundle_identity):
    """Retry exact current metadata handoff after the original late process drain.

    Caller holds the existing retention flock and is outside an active deployment.
    Different/paused selections and orphan rollback markers are never adopted.
    """
    root = Path(root).absolute()
    def assert_idle():
        if list(root.glob(".guest-deploy-lock-*")):
            raise BlockingIOError("Guest deployment in progress")
    try:
        assert_idle()
        status = get_status()
        admitted = verified_serving_current(root, status, verify=verify)
        current = root / 'current'
        if (current.resolve() != current or not current.is_dir()
                or current.stat().st_uid != os.getuid() or current.stat().st_mode & 0o022
                or current.stat().st_flags):
            raise RuntimeError('Current marker directory is unavailable')
        markers = sorted(current.glob('*.app-path'))
        if not 0 < len(markers) <= 32:
            raise RuntimeError('Current marker reconciliation bound reached')
    except BlockingIOError:
        return {'state': 'deferred', 'reason': 'deployment-in-progress', 'markers': []}
    except Exception:
        return {'state': 'deferred', 'reason': 'authenticated-completed-current-proof-unavailable', 'markers': []}
    results = []
    app = Path(admitted['appPath'])
    for marker in markers:
        slug = marker.name[:-len('.app-path')]
        try:
            assert_idle()
            if not re.fullmatch(r'[A-Za-z0-9._-]+', slug):
                raise RuntimeError('Unknown marker scope')
            original = marker_snapshot(marker)
            if original is not None and original[0][2] & 0o077:
                raise RuntimeError('Original current marker is not private')
            selected = (str(app).encode(), (str(app) + '\n').encode())
            if original is None or original[1] not in selected:
                results.append({'slug': slug, 'action': 'protected', 'reason': 'different-current-selection'})
                continue
            rollback = root / 'rollback' / marker.name
            rollback_original = marker_snapshot(rollback)
            if rollback_original is not None and rollback_original[0][2] & 0o077:
                raise RuntimeError('Original rollback marker is not private')
            if rollback_original is None:
                results.append({'slug': slug, 'action': 'unchanged', 'reason': 'no-legacy-rollback-marker'})
                continue
            originals = {marker: original, rollback: rollback_original}
            def fresh_status():
                assert_idle()
                value = get_status()
                if verified_serving_current(root, value, verify=verify) != admitted:
                    raise RuntimeError('Actual current serving identity changed during finalization')
                assert_idle()
                return value
            record_current(root, slug, app, promotion_status=status,
                           expected_active_id=admitted['generationId'], get_status=fresh_status,
                           expected_marker_snapshots=originals)
            results.append({'slug': slug, 'action': 'finalized', 'reason': 'exact-completed-current-handoff'})
        except BlockingIOError:
            results.append({'slug': slug, 'action': 'protected', 'reason': 'deployment-in-progress'})
        except Exception:
            results.append({'slug': slug, 'action': 'protected', 'reason': 'original-selection-or-serving-proof-changed'})
    return {'state': 'observed', 'markers': results}


def prune(root, *, apply=False, keep=0, min_age_seconds=3600, homes=None,
          get_references=runtime_references, now=None, source_audit=None,
          during_deploy=False, include_retired_artifacts=False, maintenance_only=False):
    root = Path(root).absolute()
    generations = root / "generations"
    if root.is_symlink() or generations.is_symlink() or root.resolve() != root:
        raise RuntimeError("Deploy root and generations must not be symlinks")
    if isinstance(keep, bool) or not isinstance(keep, int) or keep < 0 or min_age_seconds < 60:
        raise ValueError("Keep must be a nonnegative integer; minimum age is 60 seconds")
    if maintenance_only and (keep != 0 or not include_retired_artifacts or source_audit is not None):
        raise ValueError('Maintenance-only collection requires zero retention and retired-artifact mode')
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
                          root=root, preserve=apply and not maintenance_only)
    candidates = sorted(
        (p for p in generations.iterdir()
         if not p.is_symlink() and p.is_dir() and GENERATION.fullmatch(p.name)),
        key=lambda p: p.stat().st_mtime, reverse=True,
    )
    newest = set(candidates[:keep]) if source_audit is None else set()
    if source_audit is not None or include_retired_artifacts:
        controllers = root / 'controllers'
        if controllers.resolve() != controllers:
            raise RuntimeError('Controller storage must not contain symlink ancestors')
        controller_candidates = sorted(
            (p for p in controllers.iterdir()
             if not p.is_symlink() and p.is_dir() and re.fullmatch(r'[0-9a-f]{64}', p.name)),
            key=lambda p: p.stat().st_mtime, reverse=True,
        ) if controllers.exists() else []
        # Keep the newest prepared restart copy even before its launcher is committed.
        # Older copies use the same launcher, live process/open-file and session guards.
        newest.update(controller_candidates[:keep])
        candidates.extend(controller_candidates)
        retained_paths = list(generations.iterdir()) + list((root / 'backups').glob('*')) + list(root.glob('deploy-*.stage'))
        if any(p.is_symlink() for p in retained_paths):
            raise RuntimeError('Symlinked retained artifact; refusing cleanup')
        candidates.extend(p for p in (root / 'backups').glob('Aglit AI-deploy-*.app')
                          if p.is_dir() and not p.is_symlink())
        candidates.extend(p for p in root.glob('deploy-*.stage')
                          if p.is_dir() and not p.is_symlink())
        recovery = root / 'recovery'
        if recovery.resolve() != recovery:
            raise RuntimeError('Recovery storage must not contain symlink ancestors')
        # Only apps in the exact known recovery layout are considered. Receipts
        # remain in place even after their inactive app is removed.
        if recovery.exists():
            candidates.extend(p for p in recovery.iterdir()
                              if p.is_dir() and not p.is_symlink() and GENERATION.fullmatch(p.name)
                              and (p / 'Aglit AI.app').exists())
    maintenance = controller_maintenance_candidates(root) if include_retired_artifacts else []
    diagnostics = list(root.glob('.stage-deploy-*-diagnostics')) if include_retired_artifacts else []
    if len(diagnostics) > 1024:
        raise RuntimeError('Diagnostic staging inspection bound exceeded')
    candidates = maintenance if maintenance_only else candidates + maintenance + diagnostics
    results = []
    for candidate in candidates:
        reason = None
        maintenance_app = candidate in maintenance
        diagnostic_stage = candidate in diagnostics
        direct_app = candidate.parent == root / 'backups' or maintenance_app
        recovery_app = candidate.parent == root / 'recovery'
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
        elif diagnostic_stage:
            reason = 'legacy-diagnostic-stage-needs-original-retirement-proof'
        elif not direct_app and not recovery_app and set(p.name for p in candidate.iterdir()) != {"Aglit AI.app"}:
            reason = "unexpected-generation-content"
        elif app.is_symlink():
            reason = "symlinked-application"
        elif contains_release_artifacts(candidate):
            reason = "release-artifacts-need-preservation"
        elif contains_session_data(candidate):
            reason = "embedded-session-data-needs-migration"
        original_maintenance_receipt = None
        if reason is None and maintenance_app:
            try:
                original_maintenance_receipt = controller_maintenance_receipt(root, app)
            except Exception:
                reason = 'uncompleted-or-changed-maintenance-custody'
            if reason is None:
                try:
                    closed_maintenance_native_scope(app)
                except Exception:
                    reason = 'native-inode-reference-or-inspection-unavailable'
        original_recovery_receipt = None
        if reason is None and recovery_app:
            try:
                original_recovery_receipt = recovery_receipt(root, candidate)
            except Exception:
                reason = 'unrecognized-or-changed-recovery-app'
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
                if maintenance_app:
                    if controller_maintenance_receipt(root, app) != original_maintenance_receipt:
                        raise RuntimeError('Original maintenance control or payload changed')
                    closed_maintenance_native_scope(app)
                    if references_path(current_references(root), app):
                        reason = 'current-marker-recheck'
                    elif references_path(get_references(), app):
                        reason = 'live-reference-recheck'
                    else:
                        shutil.rmtree(app)
                elif recovery_app:
                    if recovery_receipt(root, candidate) != original_recovery_receipt:
                        raise RuntimeError('Recovery receipt changed before app cleanup')
                    if references_path(current_references(root), candidate):
                        reason = 'current-marker-recheck'
                    elif references_path(get_references(), candidate):
                        reason = 'live-reference-recheck'
                    else:
                        shutil.rmtree(app)
                else:
                    shutil.rmtree(candidate)
        record = {"generation": candidate.name,
                  "action": "keep" if reason else ("removed" if apply else "would-remove")}
        if reason:
            record["reason"] = reason
        if maintenance_app:
            record['artifactKind'] = 'controller-maintenance-previous-app'
            record['receiptPreserved'] = True
        if diagnostic_stage:
            record['artifactKind'] = 'legacy-diagnostic-stage'
        if recovery_app:
            record['artifactKind'] = 'recovery-app'
            record['receiptPreserved'] = True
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


def install_schedule(root, source, *, keep=0, interval=900, launch_agents=None,
                     python_executable=None, run=subprocess.run):
    """Persist the guarded collector independently of disposable app generations."""
    root = Path(root).absolute()
    if isinstance(keep, bool) or not isinstance(keep, int) or keep < 0 or interval < 60 or root.resolve() != root:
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
    parser.add_argument("--reconcile-missing-legacy-markers", action="store_true",
                        help="Repair entirely absent historical restart selections after completed promotion")
    parser.add_argument("--record-routed-app", help="Persist exact routed launch without waiting for cleanup")
    parser.add_argument("--record-current-app", help="Record an already verified promotion without pruning")
    parser.add_argument('--prepare-controller-app', help='Verify and clone a stable controller outside serving generations')
    parser.add_argument("--slug", help="Guest marker slug for --record-current-app")
    parser.add_argument("--promotion-status-base64", help="Verified supervisor status for marker reconciliation")
    parser.add_argument("--expected-active-id", help="Exact requested generation for marker reconciliation")
    parser.add_argument('--recover-stale-markers', action='store_true',
                        help='Reconcile legacy markers through exact authenticated current recording')
    parser.add_argument('--supervisor-port', type=int, default=49118)
    parser.add_argument('--repair-missing-rollback', action='store_true',
                        help='Restore only a signed rollback copy from authenticated live retirement evidence')
    parser.add_argument("--apply", action="store_true", help="Delete eligible bundles; default is dry run")
    parser.add_argument("--keep", type=int, default=0)
    parser.add_argument("--min-age-seconds", type=int, default=3600)
    parser.add_argument("--demo-source-audit-base64")
    parser.add_argument("--maintenance-only", action="store_true",
                        help="Collect only original completed controller-maintenance previous apps")
    parser.add_argument("--include-retired-artifacts", action="store_true",
                        help="Also collect known retired backups and stage bundles with the same safety checks")
    parser.add_argument("--install-schedule-source-base64",
                        help="Install this collector as recurring user maintenance without promoting an app")
    parser.add_argument("--bundle-source-base64", action="store_true",
                        help="Emit the collector with its same-release native clone helper")
    parser.add_argument("--scheduled", action="store_true",
                        help="Write bounded last-run evidence for the recurring collector")
    parser.add_argument(
        "--during-deploy",
        action="store_true",
        help="Allow collection while the guest deploy lock is held (pre-stage reclaim only)",
    )
    args = parser.parse_args()
    if args.maintenance_only and (not args.include_retired_artifacts or args.keep != 0
            or args.scheduled or args.record_current_app or args.record_routed_app
            or args.reconcile_missing_legacy_markers or args.prepare_controller_app
            or args.repair_missing_rollback or args.recover_stale_markers
            or args.install_schedule_source_base64 or args.bundle_source_base64
            or args.demo_source_audit_base64 or args.during_deploy):
        parser.error('--maintenance-only requires keep0 retired-artifact collection only')
    if args.bundle_source_base64:
        if len(sys.argv) != 2:
            parser.error('Source bundling cannot perform device operations')
        print(base64.b64encode(bundle_retention_source()).decode('ascii'))
        return
    if args.record_routed_app:
        if (not args.slug or not args.expected_active_id or args.record_current_app
                or args.promotion_status_base64 or args.recover_stale_markers or args.apply
                or args.prepare_controller_app or args.repair_missing_rollback or args.scheduled
                or args.during_deploy or args.demo_source_audit_base64 or args.include_retired_artifacts
                or args.install_schedule_source_base64 or args.reconcile_missing_legacy_markers):
            parser.error('Routed recording requires slug and exact active ID and cannot prune')
    if args.reconcile_missing_legacy_markers:
        if (not args.slug or not args.expected_active_id or args.record_current_app
                or args.promotion_status_base64 or args.recover_stale_markers or args.apply
                or args.prepare_controller_app or args.repair_missing_rollback or args.scheduled
                or args.during_deploy or args.demo_source_audit_base64 or args.include_retired_artifacts
                or args.install_schedule_source_base64):
            parser.error("Legacy reconciliation requires slug and exact active ID and cannot prune")
    if args.prepare_controller_app and any((args.record_current_app, args.slug,
            args.promotion_status_base64, args.expected_active_id, args.recover_stale_markers,
            args.repair_missing_rollback, args.apply, args.scheduled, args.during_deploy,
            args.demo_source_audit_base64, args.include_retired_artifacts,
            args.install_schedule_source_base64)):
        parser.error('Controller preparation cannot promote, repair markers or prune')
    if args.repair_missing_rollback:
        if (not args.slug or not args.expected_active_id or args.record_current_app
                or args.promotion_status_base64 or args.recover_stale_markers or args.apply
                or args.scheduled or args.during_deploy or args.demo_source_audit_base64
                or args.include_retired_artifacts or args.install_schedule_source_base64):
            parser.error('Rollback-only repair requires slug and expected ID and cannot promote or prune')
    if args.recover_stale_markers and not (args.record_current_app and args.promotion_status_base64
                                          and args.expected_active_id):
        parser.error('Marker recovery requires exact verified promotion status and current app')
    if not (args.repair_missing_rollback or args.reconcile_missing_legacy_markers or args.record_routed_app) and (args.promotion_status_base64 or args.expected_active_id):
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
                print(json.dumps({'currentMarkerFinalization': finalize_completed_current_markers(
                    root, get_status=lambda: read_supervisor_status(args.supervisor_port))}), flush=True)
                return prune(root, apply=True, keep=args.keep, min_age_seconds=args.min_age_seconds,
                             include_retired_artifacts=args.include_retired_artifacts)
        scheduled_collection(root, collect)
        return
    with (root / ".generation-retention.lock").open("a") as lock:
        if args.prepare_controller_app:
            # A scheduled collector may already own this lock when promotion finishes.
            # Do not report a failed release immediately after activating a healthy runtime.
            deadline = time.monotonic() + 300
            while True:
                try:
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    break
                except BlockingIOError:
                    if time.monotonic() >= deadline:
                        raise RuntimeError("Controller preparation waited 300 seconds for retention cleanup")
                    time.sleep(0.25)
        else:
            fcntl.flock(lock, fcntl.LOCK_EX if args.record_routed_app else fcntl.LOCK_EX | fcntl.LOCK_NB)
        if args.record_routed_app:
            print(json.dumps({'restartAppPath': record_routed_current(
                root, args.slug, args.record_routed_app, args.expected_active_id,
                get_status=lambda: read_supervisor_status(args.supervisor_port))}))
            return
        if args.reconcile_missing_legacy_markers:
            get_status = lambda: read_supervisor_status(args.supervisor_port)
            print(json.dumps({"reconciledAppPath": reconcile_missing_legacy_markers(
                root, args.slug, get_status(), args.expected_active_id, get_status=get_status)}))
            return
        if args.prepare_controller_app:
            print(json.dumps({'controllerAppPath': prepare_controller_payload(
                root, args.prepare_controller_app)}))
            return
        if args.record_current_app:
            # Promotion still requires the original exact complete cleanup receipt.
            if not args.slug or args.apply or args.during_deploy or args.demo_source_audit_base64 or args.include_retired_artifacts:
                parser.error("--record-current-app requires --slug and cannot prune")
            status = (json.loads(base64.b64decode(args.promotion_status_base64, validate=True))
                      if args.promotion_status_base64 else None)
            # The legacy flag remains compatible. Exact authenticated recording
            # now repairs current metadata directly; it must not clone an old
            # rollback or require unrelated historical retirement evidence.
            record_current(root, args.slug, args.record_current_app,
                           promotion_status=status, expected_active_id=args.expected_active_id,
                           get_status=lambda: read_supervisor_status(args.supervisor_port))
            return
        if args.repair_missing_rollback:
            get_status = lambda: read_supervisor_status(args.supervisor_port)
            snapshot = repair_missing_rollback(root, args.slug, get_status(),
                                               args.expected_active_id, get_status=get_status)
            print(json.dumps({'rollbackSnapshot': None, 'currentAppPath': snapshot,
                              'rollbackRetained': False, 'promotionFinalized': False}))
            return
        source_audit = None
        if args.demo_source_audit_base64:
            namespace = {'__name__': 'managed_demo_isolation'}
            exec(compile(base64.b64decode(args.demo_source_audit_base64), '<demo-audit>', 'exec'), namespace)
            source_audit = namespace['audit_bundle']
        if args.apply and not args.during_deploy and not args.maintenance_only:
            print(json.dumps({'currentMarkerFinalization': finalize_completed_current_markers(
                root, get_status=lambda: read_supervisor_status(args.supervisor_port))}), flush=True)
        results = prune(root, apply=args.apply, keep=args.keep, min_age_seconds=args.min_age_seconds,
                        source_audit=source_audit, during_deploy=args.during_deploy,
                        include_retired_artifacts=args.include_retired_artifacts,
                        maintenance_only=args.maintenance_only)
        if source_audit is not None and any(record['action'] != 'removed' for record in results):
            raise SystemExit('Demo isolation pending: retained source bundle still has protected references or is too recent')


if __name__ == "__main__":
    main()
