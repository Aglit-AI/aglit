#!/usr/bin/env python3
"""Remove clean, inactive Git worktrees whose commits reached master.

The default is an inventory. --apply is deliberately required for deletion.
This operates on source worktrees only, never managed app generations or user data.
"""

import argparse
import ctypes
import socket
import struct
import bisect
import fcntl
import hashlib
import stat
import json
import math
import os
from pathlib import Path
import pwd
import re
import runpy
import select
import signal
import subprocess
import sys
import threading
import time


def run(argv, *, timeout=30, check=True, env=None):
    # A Git command can own fetch/index-pack/credential children. Keep a native
    # group for this exact invocation, and forward cancellation while it exists.
    # Importing this module never installs a process-wide signal handler.
    if threading.current_thread() is not threading.main_thread():
        raise RuntimeError('Native process custody requires the original main thread')
    proc = subprocess.Popen(argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            text=True, env=env, start_new_session=True)
    previous = {}

    def stop_owned_group(signum):
        try:
            os.killpg(proc.pid, signum)
        except ProcessLookupError:
            pass
        except PermissionError:
            # Darwin may retain only zombies in a group; never treat a live or
            # unreadable group as stopped merely because signalling returned EPERM.
            status = subprocess.run(['/bin/ps', '-axo', 'pgid=,stat='], capture_output=True,
                                    text=True, timeout=3)
            rows = [line.split() for line in status.stdout.splitlines()]
            if (status.returncode or status.stderr.strip()
                    or any(len(row) != 2 or not row[0].lstrip('-').isdigit() for row in rows)
                    or any(int(group) == proc.pid and not state.startswith('Z') for group, state in rows)):
                raise

    def cancelled(signum, frame):
        handler = previous[signum]
        if handler == signal.SIG_IGN:
            return
        if callable(handler):
            handler(signum, frame)
            stop_owned_group(signum)
        else:
            raise SystemExit(128 + signum)

    try:
        for signum in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
            previous[signum] = signal.getsignal(signum)
            signal.signal(signum, cancelled)
        try:
            output, error = proc.communicate(timeout=timeout)
        except BaseException as failure:
            stop_owned_group(signal.SIGTERM)
            try:
                proc.communicate(timeout=5)
            except subprocess.TimeoutExpired:
                stop_owned_group(signal.SIGKILL)
                proc.communicate(timeout=5)
            finally:
                # A child may close its inherited pipes before its parent exits.
                # Close any remaining members of this owned group as well.
                stop_owned_group(signal.SIGKILL)
            failure.owned_process_group = proc.pid
            raise
    finally:
        for signum, handler in previous.items():
            signal.signal(signum, handler)
    result = subprocess.CompletedProcess(argv, proc.returncode, output, error)
    if check and result.returncode:
        raise RuntimeError(f"{argv[0]} failed ({result.returncode}): {result.stderr.strip()}")
    return result


# Native Agle adoption exceeded five seconds even for rev-parse under load.
# Keep every metadata/merge check bounded without treating that load as dirty
# state or preventing the installer from reaching its guarded configuration.
def git(repo, *args, timeout=15, check=True):
    # Missing partial-clone objects are unknown evidence. Reading ancestry or
    # diffs must not start a hidden download outside explicit fetch admission.
    env = {**os.environ, 'GIT_NO_LAZY_FETCH': '1', 'GIT_TERMINAL_PROMPT': '0', 'GIT_OPTIONAL_LOCKS': '0'}
    return run(["git", "--no-optional-locks", "-c", "core.fsmonitor=false", "-C", str(repo), *args],
               timeout=timeout, check=check, env=env)


def worktrees(repo):
    result = git(repo, "worktree", "list", "--porcelain", "-z", timeout=30)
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


def disposable_ignored(path, root=None):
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
    # Contract generation is reproducible source output, not a serving compiler
    # generation or signed bundle. The blanket desktop guard below hid these.
    if parts[1] == "desktop-app" and (parts[2:4] == ("src", "generated") or
                                     parts[2:5] == ("api", "src", "generated")):
        return True
    if parts == ("packages", "public-api", "remote-access-dist", ".metadata_never_index"):
        if root is None:
            return False
        try:
            marker = (root / path).lstat()
            legacy = b"Aglit deploy/generated artifacts are intentionally excluded from Spotlight indexing.\n"
            if (not stat.S_ISREG(marker.st_mode) or marker.st_uid != os.getuid()
                    or marker.st_nlink != 1 or marker.st_mode & 0o022
                    or getattr(marker, "st_flags", 0) or marker.st_size not in (0, len(legacy))):
                return False
            with (root / path).open('rb') as contents:
                return contents.read(len(legacy) + 1) in (b'', legacy)
        except OSError:
            return False
    # This source-only Console output must precede the broad desktop guard.
    if parts[1] == "desktop-app" and parts[2:4] == ("public", "remote-access"):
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
    if parts[1:4] == ("root-workspace", "src", "tools") and "generated" in parts[4:]:
        return True
    if len(parts) >= 4 and parts[2:4] == ("src", "generated"):
        return True
    if len(parts) >= 5 and parts[2:5] == ("api", "src", "generated"):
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
    # Large interactive hosts need a bounded window for a complete inventory.
    # Partial/error inventories still defer every deletion.
    lsof = native_inventory(["/usr/sbin/lsof", "-nP", "-Fpcftn"], "native-lsof", 45)
    if lsof.stderr.strip():
        raise ReferenceInventoryUnavailable({"stage": "native-lsof",
            "category": "incomplete-output", "timeoutSeconds": 45})
    return NativeReferences(ps.stdout, lsof.stdout)


class NativeReferences(str):
    def __new__(cls, processes, files):
        value = super().__new__(cls, processes + "\n" + files)
        value.processes = processes
        value.files = files
        return value


class WatchmanProtected(RuntimeError):
    pass


def watchman_require(value, reason):
    if not value:
        raise WatchmanProtected(reason)


def cached_watchman_reference(refs, path):
    """Recognize only directory handles belonging to one existing Watchman."""
    if sys.platform != "darwin" or not isinstance(refs, NativeReferences):
        return None
    aliases = {str(path)}
    if str(path).startswith("/private/"):
        aliases.add(str(path).removeprefix("/private"))
    if any(alias in refs.processes for alias in aliases):
        return None
    pid = command = kind = descriptor = None
    matching, sockets, blocks = [], {}, {}
    for line in refs.files.splitlines():
        if line.startswith("p") and line[1:].isdigit():
            pid, command, kind, descriptor = int(line[1:]), None, None, None
            blocks.setdefault(pid, [])
        if pid is None:
            continue
        blocks[pid].append(line)
        if line.startswith("c"):
            command = line[1:]
        elif line.startswith("f"):
            descriptor, kind = line[1:], None
        elif line.startswith("t"):
            kind = line[1:]
        elif line.startswith("n"):
            name = line[1:]
            if command == "watchman" and kind == "unix" and name.startswith("/") and Path(name).name == "sock":
                sockets.setdefault(pid, set()).add(name)
            if any(alias in name for alias in aliases):
                if (command != "watchman" or kind != "DIR" or not descriptor or not descriptor.isdigit() or
                        not any(name == alias or name.startswith(alias + "/") for alias in aliases)):
                    return None
                matching.append(pid)
    if not matching or len(set(matching)) != 1:
        return None
    pid = matching[0]
    if len(sockets.get(pid, ())) != 1:
        return None
    identity = run(["/bin/ps", "-p", str(pid), "-o", "uid=,comm="], timeout=3).stdout.strip().split(None, 1)
    if len(identity) != 2 or identity[0] != str(os.getuid()) or Path(identity[1]).name != "watchman":
        return None
    filtered = "\n".join(line for owner, lines in blocks.items() if owner != pid for line in lines)
    return {"pid": pid, "socket": Path(next(iter(sockets[pid]))),
            "references": NativeReferences(refs.processes, filtered)}


class ExistingWatchman:
    """JSON socket client; never execute, spawn, stop or restart the daemon."""
    def __init__(self, candidate):
        self.candidate = candidate
        self.connection = self.reader = None
        self.expires = time.monotonic() + 20

    def __enter__(self):
        path = self.candidate["socket"]
        before = path.lstat()
        watchman_require(stat.S_ISSOCK(before.st_mode) and before.st_uid == os.getuid()
                         and stat.S_IMODE(before.st_mode) == 0o600 and path.resolve() == path,
                         "watchman-socket-identity-unavailable")
        self.connection = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.connection.settimeout(3)
        try:
            self.connection.connect(str(path))
            # Native macOS sys/un.h: SOL_LOCAL=0, LOCAL_PEERPID=2.
            peer = struct.unpack("i", self.connection.getsockopt(0, 2, 4))[0]
            uid, gid = ctypes.c_uint(), ctypes.c_uint()
            native = ctypes.CDLL(None, use_errno=True).getpeereid
            native.argtypes = [ctypes.c_int, ctypes.POINTER(ctypes.c_uint), ctypes.POINTER(ctypes.c_uint)]
            native.restype = ctypes.c_int
            watchman_require(native(self.connection.fileno(), ctypes.byref(uid), ctypes.byref(gid)) == 0
                             and uid.value == os.getuid() and peer == self.candidate["pid"],
                             "watchman-peer-identity-unavailable")
            after = path.lstat()
            watchman_require((before.st_dev, before.st_ino, before.st_mode, before.st_uid) ==
                             (after.st_dev, after.st_ino, after.st_mode, after.st_uid),
                             "watchman-socket-changed")
            self.reader = self.connection.makefile("rb")
            return self
        except BaseException:
            self.connection.close()
            raise

    def __exit__(self, *_):
        if self.reader:
            self.reader.close()
        if self.connection:
            self.connection.close()

    def request(self, command):
        remaining = self.expires - time.monotonic()
        watchman_require(remaining > 0, "watchman-inspection-window-exhausted")
        self.connection.settimeout(min(3, remaining))
        self.connection.sendall(json.dumps(command, separators=(",", ":")).encode() + b"\n")
        data = self.reader.readline(4 * 1024**2 + 1)
        watchman_require(data.endswith(b"\n") and len(data) <= 4 * 1024**2,
                         "watchman-inventory-incomplete")
        result = json.loads(data)
        watchman_require(isinstance(result, dict) and not any(k in result for k in ("error", "warning", "unilateral")),
                         "watchman-inventory-unavailable")
        return result

    def require_idle(self, path):
        capabilities = self.request(["list-capabilities"])
        needed = {"cmd-watch-list", "cmd-watch-del", "cmd-trigger-list",
                  "cmd-debug-get-subscriptions", "cmd-debug-get-asserted-states"}
        watchman_require(isinstance(capabilities.get("capabilities"), list)
                         and all(isinstance(v, str) for v in capabilities["capabilities"])
                         and needed <= set(capabilities["capabilities"]), "watchman-idle-proof-unsupported")
        watches = self.request(["watch-list"])
        roots = watches.get("roots")
        watchman_require(isinstance(roots, list) and len(roots) <= 10000
                         and all(isinstance(v, str) and v.startswith("/") for v in roots),
                         "watchman-root-inventory-unavailable")
        aliases = {path, Path(str(path).removeprefix("/private"))} if str(path).startswith("/private/") else {path}
        for root in roots:
            if root == str(path):
                continue
            variants = {Path(root)}
            if root.startswith("/private/"):
                variants.add(Path(root.removeprefix("/private")))
            folded_aliases = {Path(str(v).casefold()) for v in aliases}
            folded_variants = {Path(str(v).casefold()) for v in variants}
            watchman_require(not any(a == b or a in b.parents or b in a.parents
                                     for a in folded_aliases for b in folded_variants),
                             "watchman-overlapping-watch-protected")
        # watch-del can leave directory descriptors cached after the watch itself
        # is gone. No watched ancestor/descendant may borrow that descriptor.
        if str(path) not in roots:
            return False
        subscriptions = self.request(["debug-get-subscriptions", str(path)])
        watchman_require(set(subscriptions) <= {"version", "subscriptions", "subscribers", "items", "next_serial"}
                         and all(subscriptions.get(k) == [] for k in ("subscriptions", "subscribers", "items")),
                         "watchman-active-or-unknown-subscribers")
        triggers = self.request(["trigger-list", str(path)])
        watchman_require(set(triggers) <= {"version", "triggers"} and triggers.get("triggers") == [],
                         "watchman-active-or-unknown-triggers")
        states = self.request(["debug-get-asserted-states", str(path)])
        watchman_require(set(states) <= {"version", "root", "states"} and states.get("root") == str(path)
                         and states.get("states") == [], "watchman-active-or-unknown-states")
        return True


def watchman_evidence(path, value):
    root = Path('/private/var/tmp') / ('aglit-worktree-maintenance-' + str(os.getuid()))
    root.mkdir(mode=0o700, exist_ok=True)
    info = root.lstat()
    watchman_require(stat.S_ISDIR(info.st_mode) and root.resolve() == root
                     and info.st_uid == os.getuid() and not info.st_mode & 0o077
                     and not any((parent / ".git").exists() for parent in root.parents),
                     "watchman-private-evidence-unavailable")
    target = root / path
    fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'w') as output:
        json.dump(value, output, sort_keys=True)
        output.flush()
        os.fsync(output.fileno())
    directory = os.open(root, os.O_RDONLY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)
    return str(target)


def inspect_idle_watchman(repo, path, entry, allowed_roots, refs, original, apply, deadline, maintenance_deadline):
    """Release only a proven idle cache watch; ordinary removal still rechecks everything."""
    try:
        candidate = cached_watchman_reference(refs, path)
        if candidate is None:
            return original
        provisional = inspect(repo, path, entry, allowed_roots=allowed_roots,
                              min_age_seconds=0, refs=candidate["references"])
        if provisional["action"] != "would-remove":
            original["watchmanRetentionReason"] = provisional.get("reason", "source-protected")
            return original
        with ExistingWatchman(candidate) as client:
            client.require_idle(path)
            fresh_refs = runtime_references()
            fresh = cached_watchman_reference(fresh_refs, path)
            watchman_require(fresh is not None and fresh["pid"] == candidate["pid"]
                             and fresh["socket"] == candidate["socket"], "watchman-native-references-changed")
            current = next((v for v in worktrees(repo) if v["worktree"] == str(path)), None)
            watchman_require(current == entry, "watchman-registration-changed")
            latest = inspect(repo, path, current, allowed_roots=allowed_roots,
                             min_age_seconds=0, refs=fresh["references"])
            watchman_require(latest["action"] == "would-remove" and latest.get("head") == provisional.get("head"),
                             "watchman-source-protection-changed")
            watched = client.require_idle(path)
            latest["idleWatchman"] = {"action": "would-release" if watched else "would-retire-stale-directory-handle",
                                      "pid": candidate["pid"]}
            if not apply:
                return latest
            watchman_require(time.monotonic() < deadline, "watchman-scan-window-exhausted")
            watchman_require(not maintenance_deadline or time.time() + 630 < maintenance_deadline,
                             "maintenance-window-insufficient-for-removal")
            name = 'watchman-' + str(time.time_ns()) + '-' + hashlib.sha256(os.fsencode(path)).hexdigest()[:20] + '.json'
            intent = watchman_evidence(name, {"kind": "idle-watchman-release", "state": "releasing",
                "path": str(path), "head": latest["head"], "daemonPid": candidate["pid"],
                "socket": str(candidate["socket"]), "subscriptions": 0, "triggers": 0,
                "assertedStates": 0, "watchPresent": watched, "observedAt": time.time()})
            if watched:
                result = client.request(["watch-del", str(path)])
                watchman_require(result.get("watch-del") is True and result.get("root") == str(path),
                                 "watchman-release-outcome-unconfirmed")
            watchman_require(client.require_idle(path) is False, "watchman-release-not-complete")
            receipt = watchman_evidence(name + '.receipt.json', {"kind": "idle-watchman-release",
                "state": "completed", "intent": intent, "path": str(path), "head": latest["head"],
                "daemonPid": candidate["pid"], "watchReleased": watched, "observedAt": time.time()})
            latest["idleWatchman"] = {"action": "released" if watched else "verified-unwatched",
                                      "receipt": receipt, "pid": candidate["pid"]}
            return latest
    except WatchmanProtected as error:
        original["watchmanRetentionReason"] = str(error)
    except (OSError, RuntimeError, ValueError, subprocess.TimeoutExpired):
        original["watchmanRetentionReason"] = "watchman-inspection-unavailable"
    return original


def references_after_idle_watch(refs, path, proof):
    """A dangling DIR handle is not a live consumer after authenticated unwatch.

    Every other process, argument, regular/mapped file and overlapping watch
    stays in the final native guard. Never exempt Watchman globally.
    """
    if proof.get("action") not in ("released", "verified-unwatched"):
        return refs
    try:
        candidate = cached_watchman_reference(refs, path)
        if candidate is None or candidate["pid"] != proof.get("pid"):
            return refs
        with ExistingWatchman(candidate) as client:
            watchman_require(client.require_idle(path) is False, "watchman-root-watched-again")
        return candidate["references"]
    except (OSError, RuntimeError, ValueError, subprocess.TimeoutExpired):
        return refs


def is_referenced(refs, path):
    exact = str(path)
    # A path may be an argv token, cwd, open file, or a /var alias on macOS.
    aliases = {exact}
    if exact.startswith("/private/"):
        aliases.add(exact.removeprefix("/private"))
    return any(alias in refs for alias in aliases)


def merged(repo, head):
    # Local master may contain unpublished commits and is not release authority.
    if git(repo, "merge-base", "--is-ancestor", head, "origin/master", timeout=15, check=False).returncode == 0:
        return "origin/master"
    return None


def default_allowed_roots(repo):
    roots = [repo.parent, Path("/private/tmp")]
    # Deploy launchers run in isolated worktrees. Their parent is often /tmp,
    # so also include the main checkout's sibling worktrees. Only registered
    # worktrees are inspected; explicit --allowed-root still overrides this.
    common = Path(git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir").stdout.strip())
    if common.name == ".git" and common.is_dir():
        roots.append(common.resolve().parent.parent)
    # Inspect only this repository's registered paths, including the managed
    # producer locations that older installations excluded from their scope.
    home = Path.home()
    roots.extend(home / relative for relative in (
        ".aglit-ai/pipeline/source-worktrees", ".aglit-ai/pipeline-sources",
        ".aglit-ai/release-workspaces", "Documents/Codex", ".codex/worktrees"))
    return tuple(dict.fromkeys(roots))


_required_pipeline_configs = set()


def configured_source_pins():
    """Read only declared Pipeline configuration; a stopped service still pins source."""
    default = Path.home() / '.aglit-ai/pipeline/config.json'
    declared = os.environ.get('AGLIT_PIPELINE_RUNNER_CONFIG')
    if declared:
        explicit = Path(declared)
        if not explicit.is_absolute():
            raise RuntimeError('Configured source pin inventory unavailable')
        _required_pipeline_configs.add(explicit)
    if os.path.lexists(default):
        _required_pipeline_configs.add(default)
    pins = set()

    def unique_object(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise RuntimeError('Configured source pin inventory unavailable')
            result[key] = value
        return result

    for file in sorted(_required_pipeline_configs):
        before = file.lstat()
        if (not stat.S_ISREG(before.st_mode) or file.is_symlink() or file.resolve() != file
                or before.st_uid != os.getuid() or before.st_mode & 0o077
                or before.st_nlink != 1 or before.st_size > 1048576):
            raise RuntimeError('Configured source pin inventory unavailable')
        with os.fdopen(os.open(file, os.O_RDONLY | os.O_NOFOLLOW), 'rb') as source:
            opened = os.fstat(source.fileno())
            if (opened.st_dev, opened.st_ino) != (before.st_dev, before.st_ino):
                raise RuntimeError('Configured source pin inventory changed')
            raw = source.read(1048577)
            after = os.fstat(source.fileno())
        fields = ('st_dev', 'st_ino', 'st_uid', 'st_gid', 'st_mode', 'st_nlink',
                  'st_size', 'st_mtime_ns', 'st_ctime_ns')
        current = file.lstat()
        if (len(raw) != before.st_size or any(getattr(before, key) != getattr(after, key)
                or getattr(before, key) != getattr(current, key) for key in fields)):
            raise RuntimeError('Configured source pin inventory changed')
        value = json.loads(raw, object_pairs_hook=unique_object)
        if not isinstance(value, dict):
            raise RuntimeError('Configured source pin inventory unavailable')
        pins.add(file)
        for key in ('repo', 'runnerDependencyRoot', 'compilerDependencyRoot', 'modelProxyCompilerRoot',
                    'operatorConfigRoot', 'stateDirectory', 'artifactDirectory', 'buildDirectory',
                    'releasePipelineDirectory'):
            if key not in value:
                continue
            selected = value[key]
            if not isinstance(selected, str) or not selected or not Path(selected).is_absolute():
                raise RuntimeError('Configured source pin inventory unavailable')
            pins.add(Path(selected).resolve())
    return pins


def configured_source_reference(path):
    return any(path == selected or path in selected.parents for selected in configured_source_pins())


def configured_source_disposition(path):
    try:
        return 'configured-source-pin' if configured_source_reference(path) else None
    except (OSError, ValueError, RuntimeError):
        return 'configured-source-pin-inventory-unavailable'


def controller_source(path):
    """Exact managed NEW-role pool only; build-attempt/cache roots are excluded.

    This protection applies even after an interrupted lock claim. No optional
    --state-file or absence of Git's locked file can turn it into generic source.
    """
    pool = Path(pwd.getpwuid(os.getuid()).pw_dir) / '.aglit-ai/package-cd/state/controllers/generations'
    return path == pool or pool in path.parents


class ControllerSourceGuard:
    """One original role, current SQLite owner and original Git lock custody.

    The process protocol carries paths over stdin, avoiding self-created native
    argv references to the candidate. Closing this guard never unlocks Git.
    """
    def __init__(self, node, path):
        self.path = path
        self.proc = None
        self.mutex = None
        self.ready = None
        self.claimed = False
        if (not controller_source(path) or node is None or path.name != 'source'
                or path.parent.parent != Path(pwd.getpwuid(os.getuid()).pw_dir) / '.aglit-ai/package-cd/state/controllers/generations'
                or not re.fullmatch(r'[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}', path.parent.name)):
            raise RuntimeError('Original controller source guard unavailable')
        pool = path.parent.parent.parent
        source_root = Path(__file__).resolve().parents[2]
        bundles = Path(pwd.getpwuid(os.getuid()).pw_dir) / '.aglit-ai/maintenance/prune-merged-worktrees'
        if source_root.parent != bundles or not re.fullmatch('[a-f0-9]{64}', source_root.name):
            raise RuntimeError('Sealed installed controller collector required')
        if pool.resolve() != pool or pool.is_symlink():
            raise RuntimeError('Canonical controller source pool required')
        lock = pool / 'source-collection.lock'
        fd = os.open(lock, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        try:
            info = os.fstat(fd)
            if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid()
                    or info.st_nlink != 1 or info.st_mode & 0o077):
                raise RuntimeError('Original private controller collection mutex required')
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self.mutex = os.fdopen(fd, 'r+')
            self.mutex_path, self.mutex_identity = lock, (info.st_dev, info.st_ino)
        except BaseException:
            os.close(fd)
            raise
        try:
            invocations = path.parent / 'source-retention/invocations'
            if invocations.resolve() != invocations or not invocations.is_dir():
                raise RuntimeError('New original source role required; legacy source retained')
            names = sorted(os.listdir(invocations))
            if not 0 < len(names) <= 65536:
                raise RuntimeError('Bounded original controller invocations required')
            # Unresolved/unknown later invocation custody is not silently skipped.
            for name in names:
                capsule = invocations / name
                if (not re.fullmatch(r'[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}', name)
                        or capsule.is_symlink() or capsule.resolve() != capsule
                        or not (capsule / 'admission.json').is_file()
                        or not (capsule / 'closing.json').is_file()):
                    raise RuntimeError('Unresolved controller source invocation retained')
            helper = Path(__file__).resolve().with_name('package-cd-controller-source-collect.cjs')
            self.proc = subprocess.Popen([str(node), str(helper)], stdin=subprocess.PIPE,
                                         stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                         text=True, cwd=helper.parent, start_new_session=True)
            # This current owner record is meaningful only while THIS original
            # flock is held. It cannot convert a stale/unlocked record into an
            # admission. Write and fsync before the Node child can take SQLite.
            native = runpy.run_path(str(helper.with_name('package-output-native-custody.py')),
                                   run_name='readonly_original_collector_owner')
            lease = {'kind': 'aglit-controller-source-collector-lease-v1', 'version': 1,
                     'owner': native['occurrence'](os.getpid()), 'collector': native['occurrence'](self.proc.pid),
                     'sourceRoot': str(source_root), 'sourceHashes': {name: hashlib.sha256((source_root / name).read_bytes()).hexdigest()
                       for name in ('scripts/deploy/prune-merged-worktrees.py',
                                    'scripts/deploy/package-cd-controller-source-collect.cjs',
                                    'scripts/deploy/package-cd-controller-source-retention.cjs')}}
            self.mutex.seek(0)
            self.mutex.truncate()
            self.mutex.write(json.dumps(lease, separators=(',', ':')) + '\n')
            self.mutex.flush()
            os.fsync(self.mutex.fileno())
            self.ready = self.rpc({'request': {'configurationPath': str(Path(pwd.getpwuid(os.getuid()).pw_dir) / '.aglit-ai/package-cd/config.json'),
                                              'generationId': path.parent.name, 'invocationId': names[0]}}, 'ready')
            if (self.ready['sourceRoot'] != str(path) or self.ready['capsule'] != str(invocations / names[0])
                    or self.ready['row']['sourceRoot'] != str(path)):
                raise RuntimeError('Different original controller source guard returned')
            self.resuming = (invocations / names[0] / 'intent.json').is_file()
        except BaseException:
            self.close()
            raise

    def mutex_current(self):
        if self.mutex is None:
            raise RuntimeError('Original controller mutex absent')
        held = os.fstat(self.mutex.fileno())
        named = self.mutex_path.lstat()
        if ((held.st_dev, held.st_ino) != self.mutex_identity
                or (named.st_dev, named.st_ino) != self.mutex_identity
                or named.st_uid != os.getuid() or not stat.S_ISREG(named.st_mode)
                or named.st_nlink != 1 or named.st_mode & 0o077):
            raise RuntimeError('Original controller mutex changed')

    def rpc(self, value, expected):
        self.mutex_current()
        if self.proc is None or self.proc.poll() is not None:
            raise RuntimeError('Original source guard process closed')
        self.proc.stdin.write(json.dumps(value, separators=(',', ':')) + '\n')
        self.proc.stdin.flush()
        readable, _, _ = select.select([self.proc.stdout], [], [], 40)
        if not readable:
            raise RuntimeError('Original source guard timed out')
        line = self.proc.stdout.readline(1048577)
        if not line.endswith('\n') or len(line) > 1048576:
            raise RuntimeError('Bounded original source response required')
        result = json.loads(line)
        if not isinstance(result, dict) or result.get('state') != expected:
            raise RuntimeError('Original controller source guard deferred')
        self.mutex_current()
        return result

    def current(self):
        self.rpc({'assert': True}, 'unchanged')

    def permits(self, path, entry):
        if path != self.path or self.ready is None:
            return False
        # A newly created lock always wins after our original lock was claimed.
        if self.claimed or self.resuming:
            return 'locked' not in entry
        return entry.get('locked') == 'Persistent Package CD controller generation'

    def claim(self):
        self.current()
        source = Path(__file__).resolve().parent
        core = runpy.run_path(str(source / 'package-cd-controller-source-lock.py'),
                             run_name='original_controller_lock_custody')
        native = runpy.run_path(str(source / 'package-output-native-custody.py'),
                               run_name='readonly_original_controller_native')
        result = core['claim_original_lock'](self.ready['row'], self.ready['capsule'], native, self.current)
        if result.get('state') != 'claimed' or result.get('sourceRemovalAuthorized') is not False:
            raise RuntimeError('Original source lock custody unavailable')
        self.claimed = True

    def hold_removal(self):
        self.rpc({'holdRemoval': True}, 'removal-window-held')

    def close(self):
        if self.proc is not None:
            try:
                if self.proc.poll() is None:
                    self.proc.stdin.close()
                    self.proc.wait(timeout=40)
            except (OSError, subprocess.TimeoutExpired):
                # Only our actual Popen child may be stopped; source remains
                # under the unconditional canonical role protection on refusal.
                if self.proc.poll() is None:
                    self.proc.terminate()
                    self.proc.wait(timeout=5)
            finally:
                for stream in (self.proc.stdout, self.proc.stderr):
                    if stream:
                        stream.close()
                self.proc = None
        if self.mutex is not None:
            self.mutex.close()
            self.mutex = None


def inspect(repo, path, entry, *, allowed_roots, min_age_seconds, refs, controller_guard=None):
    # min_age_seconds is accepted for older operational callers; age no longer
    # determines eligibility. Fresh merge, content and activity guards do.
    record = {"path": str(path), "action": "keep"}
    if controller_source(path) and (controller_guard is None or not controller_guard.permits(path, entry)):
        record["reason"] = "controller-source-original-guard-required"
        return record
    if path == repo or (path / ".git").is_dir():
        record["reason"] = "main-checkout"
        return record
    if entry.get("branch") == "refs/heads/master":
        record["reason"] = "integration-checkout"
        return record
    configured = configured_source_disposition(path)
    if configured:
        record["reason"] = configured
        return record
    if "locked" in entry and not (controller_guard and controller_guard.permits(path, entry)):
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
        head = git(path, "rev-parse", "HEAD", timeout=15).stdout.strip()
        record["head"] = head
        merged_into = merged(repo, head)
        if not merged_into:
            record["reason"] = "unmerged-commit"
            return record
        # Any untracked directory already blocks removal; enumerating every file
        # beneath it adds IO without changing eligibility. Git still reports
        # tracked/staged changes and untracked files at the checkout root.
        if git(path, "status", "--porcelain=v1", "--untracked-files=normal", timeout=15).stdout:
            record["reason"] = "dirty-or-untracked"
            return record
        ignored = git(path, "ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z", timeout=15).stdout.split("\0")
        ignored = [name for name in ignored if name]
        protected = [name for name in ignored if not disposable_ignored(name, path)]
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


def rotate_entries(entries, after):
    ordered = sorted(entries, key=lambda item: item["worktree"])
    offset = bisect.bisect_right([item["worktree"] for item in ordered], after)
    return ordered[offset:] + ordered[:offset]


def removal_intent(repo, path, entry, record):
    # A timeout can interrupt Git after it has removed only some tracked files.
    # Persist the accepted original state before mutation, separately from stdout.
    root = Path('/private/var/tmp') / ('aglit-worktree-maintenance-' + str(os.getuid()))
    root.mkdir(mode=0o700, exist_ok=True)
    metadata = root.lstat()
    if (not stat.S_ISDIR(metadata.st_mode) or root.resolve() != root
            or metadata.st_uid != os.getuid() or metadata.st_mode & 0o077
            or any((parent / '.git').exists() for parent in root.parents)):
        raise RuntimeError('Private outside-Git removal evidence required')
    target = root / (str(time.time_ns()) + '-' + hashlib.sha256(os.fsencode(path)).hexdigest()[:20] + '.json')
    volume = os.statvfs(path)
    value = {**record, 'action': 'removing', 'repo': str(repo), 'registration': entry,
             'gitLink': (path / '.git').read_text(), 'ownerPid': os.getpid(),
             'freeBytesBefore': volume.f_bavail * volume.f_frsize, 'observedAt': time.time()}
    with open(target, 'x', opener=lambda file, flags: os.open(file, flags | os.O_NOFOLLOW, 0o600)) as out:
        json.dump(value, out, sort_keys=True)
        out.flush()
        os.fsync(out.fileno())
    directory = os.open(root, os.O_RDONLY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)
    return str(target)


def removal_receipt(repo, path, intent):
    original = json.loads(Path(intent).read_text())
    if path.exists() or any(item['worktree'] == str(path) for item in worktrees(repo)):
        raise RuntimeError('Native worktree removal remains incomplete')
    volume = os.statvfs(repo)
    value = {'state': 'completed', 'path': str(path), 'head': original['head'],
             'intent': intent, 'freeBytesBefore': original['freeBytesBefore'],
             'freeBytesAfter': volume.f_bavail * volume.f_frsize, 'observedAt': time.time()}
    value['netFreeBytes'] = value['freeBytesAfter'] - value['freeBytesBefore']
    receipt = intent + '.receipt.json'
    with open(receipt, 'x', opener=lambda file, flags: os.open(file, flags | os.O_NOFOLLOW, 0o600)) as out:
        json.dump(value, out, sort_keys=True)
        out.flush()
        os.fsync(out.fileno())
    directory = os.open(Path(receipt).parent, os.O_RDONLY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)
    return receipt


def acquire_state(path, repo):
    """Cursor changes scheduling only; every deletion still needs fresh guards."""
    if path.is_symlink() or not path.parent.is_dir():
        raise RuntimeError("Unsafe maintenance state")
    parent = path.parent.stat()
    if parent.st_uid != os.getuid() or parent.st_mode & 0o022:
        raise RuntimeError("Maintenance state requires an owner-writable directory")
    fd = os.open(str(path) + ".lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    lock = os.fdopen(fd, "r+")
    info = os.fstat(fd)
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_nlink != 1:
        lock.close()
        raise RuntimeError("Unsafe maintenance lock")
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        lock.close()
        raise RuntimeError("Maintenance already running") from None
    after = ""
    if path.exists():
        info = path.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_size > 16384 or info.st_uid != os.getuid():
            lock.close()
            raise RuntimeError("Unsafe maintenance cursor")
        data = json.loads(path.read_text())
        if data.get("repo") != str(repo) or not isinstance(data.get("after"), str):
            lock.close()
            raise RuntimeError("Invalid maintenance cursor")
        after = data["after"]
    return lock, after


def save_cursor(path, repo, after):
    temporary = path.with_name(path.name + "." + str(os.getpid()) + ".tmp")
    with temporary.open("x") as output:
        os.chmod(temporary, 0o600)
        json.dump({"repo": str(repo), "after": after, "observedAt": time.time()}, output)
        output.flush()
        os.fsync(output.fileno())
    os.replace(temporary, path)


def capture_retention_disposition(value):
    """Keep expected live inputs; retry incomplete or failed cleanup passes."""
    if (not isinstance(value, dict)
            or value.get("kind") != "aglit-package-cd-capture-dependency-retention-v1"
            or not isinstance(value.get("rows"), list)):
        raise ValueError("Unknown capture dependency result")
    deferred = []
    for row in value["rows"]:
        if not isinstance(row, dict) or row.get("state") not in (
                "retired", "partially-retired", "deferred", "preserved"):
            raise ValueError("Unknown capture dependency outcome")
        if (row["state"] in ("partially-retired", "deferred")
                or row["state"] == "preserved" and row.get("reason") not in (
                    "selected-input", "package-owner-busy")):
            deferred.append(str(row.get("reason") or row["state"])[:240])
    return {"state": "deferred" if deferred else "complete",
            "deferredCount": len(deferred), "reasons": sorted(set(deferred))[:16]}


def main():
    # Darwin background-role inheritance can stall process creation itself,
    # before subprocess timeouts begin. Clear this collector's role before
    # native guards; never raise CPU nice priority or change another process.
    if sys.platform == "darwin":
        nice = os.getpriority(os.PRIO_PROCESS, 0)
        os.setpriority(4, 0, 0)  # PRIO_DARWIN_PROCESS, revoke PRIO_DARWIN_BG.
        if os.getpriority(os.PRIO_PROCESS, 0) != nice:
            raise RuntimeError("Maintenance CPU priority changed")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=Path(__file__).resolve().parents[2])
    parser.add_argument("--allowed-root", type=Path, action="append",
                        help="Repeat to include multiple checkout locations")
    parser.add_argument("--min-age-hours", type=float, default=0,
                        help="Deprecated compatibility option; merged worktrees have no age delay")
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--fetch", action="store_true", help="Refresh origin/master before inspection")
    parser.add_argument("--max-removals", type=int, default=2)
    parser.add_argument("--budget-seconds", type=float, default=30)
    parser.add_argument("--install-launch-agent", action="store_true")
    parser.add_argument("--state-file", type=Path, help="Apply-only persistent fair-scan cursor and exclusive lock")
    parser.add_argument("--controller-node", type=Path, help="Existing native Node for original new controller-source guards")
    parser.add_argument("--controller-sources-only", action="store_true",
                        help="Authenticated pre-admission event: inspect only the canonical managed controller source pool")
    parser.add_argument("--capture-dependencies", action="store_true",
                        help="Also inspect bounded original CLOSED capture dependency graphs; source/Git/cache stay")
    args = parser.parse_args()
    if args.controller_node and (not args.controller_node.is_absolute() or args.controller_node.resolve() != args.controller_node
            or not args.controller_node.is_file() or args.controller_node.is_symlink()):
        parser.error("--controller-node must be the original canonical native executable")
    maintenance_deadline = float(os.environ.get("AGLIT_WORKTREE_MAINTENANCE_DEADLINE_MS", "0")) / 1000
    if not math.isfinite(maintenance_deadline) or maintenance_deadline < 0:
        parser.error("Invalid maintenance deadline")
    repo = args.repo.absolute()
    if args.state_file and not args.apply:
        parser.error("--state-file requires --apply")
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
        install_launch_agent(repo, allowed_roots, preserve_roots=args.allowed_root is None,
                             controller_node=args.controller_node)
        return
    # Enumerate all registrations before any mutation. Unknown rows are retained.
    state_lock, after = (acquire_state(args.state_file, repo) if args.state_file else (None, ""))
    controller_guard = None
    capture_deferred = False
    try:
        try:
            entries = rotate_entries([entry for entry in worktrees(repo)
                                      if not args.controller_sources_only or controller_source(Path(entry["worktree"]))], after)
        except (OSError, RuntimeError, subprocess.TimeoutExpired) as error:
            print(json.dumps({"registrationComplete": False, "removed": 0,
                              "deferredDetail": deferred_detail("git-worktree-list", error, 30)}))
            return 75
        blocker = None
        blocker_detail = None
        if args.fetch:
            try:
                git(repo, "fetch", "--quiet", "origin", "refs/heads/master:refs/remotes/origin/master", timeout=120)
            except (RuntimeError, subprocess.TimeoutExpired) as error:
                blocker = "master-fetch-failed"
                blocker_detail = deferred_detail("git-fetch", error, 120)
        try:
            refs = "" if blocker else runtime_references()
        except (OSError, RuntimeError, subprocess.TimeoutExpired) as error:
            refs = ""
            blocker = "native-reference-inventory-unavailable"
            blocker_detail = (error.detail if isinstance(error, ReferenceInventoryUnavailable)
                              else {"stage": "native-inventory", "category": "unavailable"})
        if args.capture_dependencies and args.apply and not blocker:
            try:
                if not args.controller_node:
                    raise RuntimeError("Original native capture collector Node required")
                command = [str(args.controller_node), str(Path(__file__).with_name("package-cd-capture-dependencies.cjs")),
                           "--inside", str(Path(pwd.getpwuid(os.getuid()).pw_dir) / ".aglit-ai/package-cd/config.json")]
                result = subprocess.run(command, capture_output=True, text=True, timeout=240,
                                        env={**os.environ, "PYTHONDONTWRITEBYTECODE": "1", "NODE_NO_WARNINGS": "1"})
                if result.returncode or result.stderr or len(result.stdout) > 4 * 1024 * 1024:
                    raise RuntimeError("Optional capture dependency pass deferred")
                value = json.loads(result.stdout)
                disposition = capture_retention_disposition(value)
                capture_deferred = disposition["state"] == "deferred"
                print(json.dumps({"captureDependencyRetention": value,
                                  "captureDependencyDisposition": disposition}))
            except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired) as error:
                capture_deferred = True
                print(json.dumps({"captureDependencyRetention": {"state": "preserved", "reason": str(error)[:200]},
                                  "captureDependencyDisposition": {"state": "deferred", "deferredCount": 1}}))
        # The shared fetch/native preflight must not consume the entire scan budget.
        deadline = time.monotonic() + args.budget_seconds
        records = []
        removed_count = 0
        inspected_count = 0
        window_deferred = False
        for entry in entries:
            path = Path(entry["worktree"])
            reason = blocker
            if time.monotonic() >= deadline:
                reason = reason or "inspection-budget-exhausted"
            if removed_count >= args.max_removals:
                reason = reason or "per-run-removal-limit"
            if not reason and controller_source(path):
                try:
                    controller_guard = ControllerSourceGuard(args.controller_node, path)
                except (OSError, ValueError, KeyError, RuntimeError, subprocess.TimeoutExpired):
                    reason = "controller-source-custody-or-reference-deferred"
            if reason:
                record = {"path": str(path), "action": "keep", "reason": reason}
                if blocker_detail:
                    record["deferredDetail"] = blocker_detail
            else:
                record = inspect(repo, path, entry, allowed_roots=allowed_roots,
                                 min_age_seconds=0, refs=refs, controller_guard=controller_guard)
            if not reason and record.get("reason") == "live-process-or-open-file":
                record = inspect_idle_watchman(repo, path, entry, allowed_roots, refs, record,
                                                args.apply, deadline, maintenance_deadline)
                if record.get("watchmanRetentionReason") == "maintenance-window-insufficient-for-removal":
                    window_deferred = True
            if args.apply and record["action"] == "would-remove":
                # Re-read registration, Git state and native references immediately
                # before non-force removal. A new lock, branch, commit or user file wins.
                try:
                    current = next((item for item in worktrees(repo) if item["worktree"] == str(path)), None)
                    if current != entry or time.monotonic() >= deadline:
                        latest = {"path": str(path), "action": "keep", "reason": "registration-changed-or-budget-exhausted"}
                    else:
                        current_refs = runtime_references()
                        if "idleWatchman" in record:
                            current_refs = references_after_idle_watch(current_refs, path, record["idleWatchman"])
                        latest = inspect(repo, path, current, allowed_roots=allowed_roots,
                                         min_age_seconds=0, refs=current_refs, controller_guard=controller_guard)
                    if "idleWatchman" in record:
                        latest["idleWatchman"] = record["idleWatchman"]
                    # Reserve the full 600-second native removal window plus
                    # shutdown margin before making a checkout partially absent.
                    if (latest["action"] == "would-remove" and maintenance_deadline
                            and time.time() + 630 >= maintenance_deadline):
                        latest.update(action="keep", reason="maintenance-window-insufficient-for-removal")
                        window_deferred = True
                    if latest["action"] == "would-remove" and latest.get("head") == record.get("head"):
                        configured = configured_source_disposition(path)
                        if configured:
                            raise RuntimeError(configured)
                        if controller_guard:
                            # Claim only the original lock. An exclusive rename
                            # is not inode-CAS: the core preserves raced bytes.
                            controller_guard.claim()
                            current = next((item for item in worktrees(repo) if item['worktree'] == str(path)), None)
                            expected = {key: value for key, value in entry.items() if key != 'locked'}
                            if current != expected:
                                raise RuntimeError('Controller registration changed after original claim')
                            controller_guard.current()
                            latest = inspect(repo, path, current, allowed_roots=allowed_roots,
                                             min_age_seconds=0, refs=runtime_references(), controller_guard=controller_guard)
                            if latest['action'] != 'would-remove' or latest.get('head') != record.get('head'):
                                raise RuntimeError('Controller source changed after original claim')
                            # Keep the original SQLite owner alive for the full
                            # bounded Git operation, including timeout drain.
                            controller_guard.hold_removal()
                        record['removalIntent'] = removal_intent(repo, path, current, latest)
                        # Large generated dependency trees exceeded 30 seconds,
                        # leaving a dirty half-removed checkout forever protected.
                        removed = git(repo, "worktree", "remove", "--", str(path), timeout=600, check=False)
                        if removed.returncode:
                            record.update(action="keep", reason="git-remove-failed", detail=removed.stderr.strip()[:240])
                        else:
                            record['removalReceipt'] = removal_receipt(repo, path, record['removalIntent'])
                            record["action"] = "removed"
                            removed_count += 1
                            # Keep branch refs as recovery pointers; never delete remote refs.
                    else:
                        record = latest
                        if record["action"] == "would-remove":
                            record.update(action="keep", reason="head-changed")
                except (OSError, ValueError, KeyError, RuntimeError, subprocess.TimeoutExpired) as error:
                    record.update(action="keep", reason="removal-deferred", detail=str(error)[:240])
                    if isinstance(error, ReferenceInventoryUnavailable):
                        record["deferredDetail"] = error.detail
            if not reason:
                inspected_count += 1
                after = str(path)
                if args.state_file:
                    save_cursor(args.state_file, repo, after)
            records.append(record)
            print(json.dumps(record, sort_keys=True), flush=True)
            if controller_guard:
                controller_guard.close()
                controller_guard = None
        # Never prune unrelated missing registrations or delete recovery branch refs.
        print(json.dumps({"observedAt": time.time(), "registeredCount": len(entries),
                          "representedCount": len(records), "registrationComplete": True,
                          "inspectedCount": inspected_count, "nextAfter": after,
                          "summary": {key: sum(item["action"] == key for item in records)
                                      for key in ("removed", "would-remove", "keep")}}, sort_keys=True))
        if blocker or window_deferred or capture_deferred:
            # A failed shared preflight is deferred work, not a successful pass.
            # launchd retries temporary failures without consuming hourly cadence.
            return 75
    finally:
        if controller_guard:
            controller_guard.close()
        if state_lock:
            state_lock.close()


def install_launch_agent(repo, allowed_roots, *, preserve_roots=False, controller_node=None):
    # Replace this process so installation and the native lease share one owned
    # lifetime; a caller interruption must not orphan a maintenance installer.
    installer = Path(__file__).resolve().with_name("install-worktree-retention.py")
    command = [sys.executable, str(installer), "--apply", "--repo", str(repo)]
    for root in allowed_roots:
        command.extend(("--allowed-root", str(root)))
    if preserve_roots:
        command.append("--preserve-existing-roots")
    if controller_node:
        command.extend(("--controller-node", str(controller_node)))
    os.execv(sys.executable, command)


if __name__ == "__main__":
    sys.exit(main())
