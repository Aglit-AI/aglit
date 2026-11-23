#!/usr/bin/env python3
"""Bound disposable build data without inspecting authored checkouts or VM disks."""
import argparse, contextlib, glob, hashlib, json, os, pathlib, plistlib, re
try:
    import fcntl
except ImportError:
    fcntl = None
import shutil, stat, subprocess, sys, tempfile, time

GIB = 1024 ** 3
# Bump when the policy changes; device-storage-reclaim.cjs reinstalls an older
# installed copy from Pipeline source so devices never keep a stale collector.
VERSION = 2
LABEL = 'ai.aglit.disposable-build-budget'
STATE = pathlib.Path.home() / 'Library/Application Support/Aglit Storage Budget'
PROTECTED = {'.git', '.ssh', '.codex', '.claude', 'profiles', 'user-data', 'keychains', 'signing', 'credentials.json', 'auth.json', 'pnpm', 'native-pnpm-store', 'metadata', 'node_modules', 'store'}
PATTERNS = [
    ('.aglit-ai/pipelines/cache/*', 0),
    ('.aglit-ai/pipelines/*/release/*', 2),
    ('.aglit-ai/pipelines/*/.build/releases/*', 2),
    ('.aglit-ai/pipelines/*/go-cache/*', 0),
    ('.aglit-ai/pipelines/*/*/target/*', 0),
    ('.aglit-ai/pipelines/*/builds/*/*/source/packages/mobile-app/android/app/build/intermediates/*', 0),
    ('Projects/personas-worktrees/*/apps/*/.build/releases/*', 2),
    ('Library/Developer/Xcode/DerivedData/*', 0),
    ('Library/Developer/Xcode/Archives/*/*.xcarchive', 2),
]
# Bounded retention for terminal Pipeline outputs (Allen, 2026-11-22: "prevent it
# from happening for good"). These are collected by count, not only under disk
# pressure: keep the newest `keep` per family, preserve run metadata/receipts,
# and remove only the payload folder. TestFlight keeps uploaded builds and
# `uploadSymbols` sends dSYMs to App Store Connect, so the two newest archives
# cover local rollback/re-export while older ones are regenerable from source.
RETENTION = [
    # (glob relative to home, keep, family)
    ('.aglit-ai/pipelines/mobile-staging-ios/pipeline-*/*.xcarchive', 2, 'ios-run-archive'),
    ('.aglit-ai/pipelines/mobile-staging-ios/pipeline-*/export*', 2, 'ios-run-export'),
    ('.aglit-ai/pipelines/mobile-staging-ios-retained/*/output', 2, 'ios-superseded-output'),
]
NATIVE_COHORTS = '.aglit-ai/pipelines/mobile-native-ios/cohorts'
NATIVE_COHORT_OWNER = 'aglit-mobile-release-native-v1'
MAX_BYTES = 40 * GIB
MAX_ENTRIES = 200000
QUIET_SECONDS = 2 * 3600
MAX_REMOVALS = 12
PRESSURE_REMOVALS = 32

class Deferred(Exception):
    pass

def disk():
    value = shutil.disk_usage(pathlib.Path.home())
    return {'freeBytes': value.free, 'totalBytes': value.total,
            'reserveBytes': min(50 * GIB, int(value.total * .20))}

def persist(value):
    STATE.mkdir(parents=True, exist_ok=True, mode=0o700)
    file = STATE / 'status.json'
    data = (json.dumps(value, indent=2) + '\n').encode()
    if len(data) > 65536:
        raise Deferred('status-budget')
    fd, temp = tempfile.mkstemp(prefix='.status-', dir=STATE)
    try:
        with os.fdopen(fd, 'wb') as stream:
            stream.write(data)
        os.replace(temp, file)
    finally:
        with contextlib.suppress(FileNotFoundError):
            os.unlink(temp)

def stamp(p):
    s = p.lstat()
    return (s.st_dev, s.st_ino, s.st_mtime_ns)

def native_references():
    if sys.platform != 'darwin':
        raise Deferred('native-platform-unavailable')
    ps = subprocess.run(['/bin/ps', '-axo', 'pid=,args='], capture_output=True,
                        text=True, timeout=10, check=True).stdout
    # A live compiler/package writer may be filling a shared cache without naming
    # it in argv, so generic cache candidates wait for it. Terminal retention
    # candidates rely on the exact path/scope reference check below instead:
    # a capacity wait runs inside a pnpm script and must still reclaim them.
    writer = bool(re.search(r'(?:^|[ /])(?:pnpm|npm|npx|uv|pip3?|go|cargo|rustc|clang(?:\+\+)?|gcc|cmake|ninja|xcodebuild|gradle|bundle|pod)(?:\.c?js)?(?:\s|$)', ps, re.MULTILINE))
    opened = subprocess.run(['/usr/sbin/lsof', '-nP', '-Fpcn'], capture_output=True,
                            text=True, timeout=30)
    if opened.returncode not in (0, 1) or any(x in opened.stderr.lower() for x in ('permission denied', 'can\'t stat', 'cannot stat')):
        raise Deferred('native-file-inventory-incomplete')
    pins = []
    for folder in [pathlib.Path.home() / 'Library/LaunchAgents', pathlib.Path('/Library/LaunchAgents')]:
        if not folder.is_dir():
            continue
        for p in list(folder.glob('*.plist'))[:500]:
            try:
                with p.open('rb') as stream:
                    value = plistlib.load(stream)
                pins.extend([value.get('Program', ''), value.get('WorkingDirectory', '')])
                pins.extend(value.get('ProgramArguments', []))
            except (OSError, ValueError, plistlib.InvalidFileException):
                raise Deferred('service-pin-inventory-incomplete')
    return ps + '\n' + opened.stdout + '\n' + '\n'.join(str(x) for x in pins), writer

SECRET_NAMES = {'.ssh', 'keychains', 'signing', 'credentials.json', 'auth.json'}

def du_measure(p):
    # Producer-owned native cohorts hold >200k generated files (Cargo/Go/Gradle/
    # Konan/Rust targets); measure natively instead of walking in Python.
    result = subprocess.run(['/usr/bin/du', '-skx', str(p)], capture_output=True, text=True, timeout=180)
    if result.returncode:
        raise Deferred('native-measure-unavailable')
    return int(result.stdout.split()[0]) * 1024

def cohort_quiet_mtime(p):
    newest = p.stat().st_mtime
    for name in ('manifest.json', 'consumers', 'owner.json'):
        with contextlib.suppress(FileNotFoundError):
            newest = max(newest, (p / name).stat().st_mtime)
    consumers = p / 'consumers'
    if consumers.is_dir():
        for pin in list(consumers.iterdir())[:4096]:
            with contextlib.suppress(FileNotFoundError):
                newest = max(newest, pin.lstat().st_mtime)
    return newest

def live_cohort_pin(p):
    consumers = p / 'consumers'
    if not consumers.exists():
        return False
    if consumers.is_symlink() or not consumers.is_dir():
        return True
    for pin in list(consumers.iterdir())[:4096]:
        match = re.fullmatch(r'([1-9][0-9]*)-[0-9a-f]{32}\.json', pin.name)
        if not match:
            return True  # unknown pin shape: keep the cohort for the producer
        try:
            os.kill(int(match.group(1)), 0)
            return True  # possibly the original consumer (or PID reuse): keep
        except ProcessLookupError:
            continue
        except PermissionError:
            return True
    return False

def superseded_native_cohorts(home):
    """Completed cohorts older than the newest completed one, owned by the iOS
    native producer. Incomplete cohorts stay with the producer's own closure
    proof (release-native-inputs.py retires those); the newest completed cohort
    is the warm cache and component source for the next build."""
    root = home / NATIVE_COHORTS
    if not root.is_dir() or root.is_symlink():
        return []
    completed = []
    for c in list(root.iterdir())[:64]:
        try:
            if c.is_symlink() or not c.is_dir() or c.lstat().st_uid != os.getuid():
                continue
            owner = json.loads((c / 'owner.json').read_text())
            manifest = c / 'manifest.json'
            if owner.get('owner') != NATIVE_COHORT_OWNER or owner.get('fingerprint', c.name) != c.name or not manifest.is_file():
                continue
            completed.append((manifest.stat().st_mtime, c))
        except (OSError, ValueError, AttributeError):
            continue
    completed.sort(reverse=True)
    return [c for _, c in completed[1:]]

def measure(p, deadline, remaining, generated=False):
    initial = stamp(p)
    bytes_used = 0
    newest = 0
    seen = set()
    for root, dirs, files in os.walk(p, followlinks=False):
        if time.monotonic() > deadline:
            raise Deferred('scan-time-budget')
        dirs[:] = [n for n in dirs if not pathlib.Path(root, n).is_symlink()]
        for name in dirs + files:
            remaining[0] -= 1
            if remaining[0] < 0:
                raise Deferred('scan-entry-budget')
            if generated and name.lower() not in SECRET_NAMES:
                pass
            elif name.lower() in PROTECTED:
                generated_swift_checkout = name.lower() == '.git' and str(p).startswith(str(pathlib.Path.home() / 'Library/Developer/Xcode/DerivedData') + os.sep)
                if not generated_swift_checkout:
                    raise Deferred('protected-content')
            item = pathlib.Path(root, name)
            s = item.lstat()
            if s.st_dev != initial[0] or s.st_uid != os.getuid():
                raise Deferred('foreign-volume-or-owner')
            if stat.S_ISLNK(s.st_mode):
                continue
            if not (stat.S_ISDIR(s.st_mode) or stat.S_ISREG(s.st_mode)):
                raise Deferred('non-generated-file-type')
            newest = max(newest, s.st_mtime)
            key = (s.st_dev, s.st_ino)
            if key not in seen:
                bytes_used += getattr(s, 'st_blocks', 0) * 512
                seen.add(key)
    return {'path': str(p), 'bytes': bytes_used, 'mtime': max(p.stat().st_mtime, newest), 'identity': initial}

def candidates(deadline):
    home = pathlib.Path.home()
    found, retained = [], []
    remaining = [MAX_ENTRIES]
    groups = {}
    # The iOS producer owns its compiler cache and preparation catalog.
    # Keep its warm toolchains and custody records outside generic pruning.
    producer_owned = {home / '.aglit-ai/pipelines/cache' / name
                      for name in ('ios-native-compiler', 'mobile-preparations')}
    for pattern, keep in PATTERNS:
        for text in glob.glob(str(home / pattern))[:1000]:
            p = pathlib.Path(text)
            if p in producer_owned:
                continue
            if not p.is_dir() or p.is_symlink() or p.resolve() != p or p.name.lower() in PROTECTED:
                continue
            parent = home / "Library/Developer/Xcode/Archives" if pattern.endswith("*.xcarchive") else p.parent
            groups.setdefault((parent, keep), []).append(p)
    # Only terminal, producer-owned job scratch is eligible. Keep manifests,
    # final candidates, publication receipts, source and dependency lanes.
    for manifest in list((home / '.aglit-ai/pipelines/artifacts/jobs').glob('*/build.json'))[:1000]:
        try:
            if manifest.stat().st_size > 65536:
                continue
            value = json.loads(manifest.read_text())
            p = manifest.parent / 'outputs'
            if value.get('finished') is not True or value.get('children') != [] or value.get('state') not in ('admitted', 'failed'):
                continue
            pid = value.get('ownerPid')
            if not isinstance(pid, int) or pid < 2:
                continue
            try:
                os.kill(pid, 0)
                continue
            except ProcessLookupError:
                pass
            except PermissionError:
                continue
            retained_candidate = value.get('retainedCandidate')
            if retained_candidate and (pathlib.Path(retained_candidate) == p or p in pathlib.Path(retained_candidate).parents):
                continue
            if p.is_dir():
                groups.setdefault((manifest.parent, 0), []).append(p)
        except (OSError, ValueError, TypeError):
            continue
    for pattern, keep, family in RETENTION:
        for text in glob.glob(str(home / pattern))[:1000]:
            p = pathlib.Path(text)
            if p.is_dir() and not p.is_symlink() and p.resolve() == p:
                groups.setdefault((family, keep), []).append(p)
    # A cohort is first renamed out of cohorts/ so the producer never sees a
    # half-deleted cohort that still has manifest.json; finish interrupted ones.
    cohort_parent = (home / NATIVE_COHORTS).parent
    for p in sorted(cohort_parent.glob('.retiring-cohort-*'))[:8] if cohort_parent.is_dir() else []:
        with contextlib.suppress(OSError, subprocess.SubprocessError, Deferred):
            if p.is_dir() and not p.is_symlink() and p.lstat().st_uid == os.getuid():
                found.append({'path': str(p), 'bytes': du_measure(p), 'mtime': 0, 'identity': stamp(p),
                              'family': 'ios-retiring-native-cohort', 'terminal': True})
    for p in superseded_native_cohorts(home):
        try:
            if live_cohort_pin(p):
                retained.append({'path': str(p), 'reason': 'live-native-consumer-pin'})
                continue
            if time.time() - cohort_quiet_mtime(p) < QUIET_SECONDS:
                retained.append({'path': str(p), 'reason': 'recent-writer'})
                continue
            found.append({'path': str(p), 'bytes': du_measure(p), 'mtime': cohort_quiet_mtime(p),
                          'identity': stamp(p), 'family': 'ios-superseded-native-cohort', 'terminal': True})
        except (OSError, subprocess.SubprocessError, Deferred) as error:
            retained.append({'path': str(p), 'reason': str(error) if isinstance(error, Deferred) else 'filesystem-unavailable'})
    families = {family for _, _, family in RETENTION}
    visited = set()
    for (parent, keep), items in groups.items():
        terminal = parent in families
        for index, p in enumerate(sorted(set(items), key=lambda v: v.stat().st_mtime, reverse=True)):
            if p in visited:
                continue
            visited.add(p)
            if index < keep:
                retained.append({'path': str(p), 'reason': 'newest-release'})
                continue
            try:
                if p.lstat().st_uid != os.getuid() or p.resolve() != p:
                    raise Deferred('owner-or-path')
                row = measure(p, deadline, remaining, generated=terminal)
                if terminal:
                    row.update(family=parent, terminal=True)
                if time.time() - row['mtime'] < QUIET_SECONDS:
                    retained.append({'path': str(p), 'reason': 'recent-writer'})
                    continue
                found.append(row)
            except (OSError, Deferred) as error:
                retained.append({'path': str(p), 'reason': str(error) if isinstance(error, Deferred) else 'filesystem-unavailable'})
                if time.monotonic() > deadline or remaining[0] < 0:
                    return found, retained
    return found, retained

def collect(apply, pressure=False):
    if sys.platform != "darwin":
        raise Deferred("native-platform-unavailable")
    STATE.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (STATE / 'run.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return {'state': 'already-running'}
        before = disk()
        report = {'version': VERSION, 'pressure': pressure, 'checkedAt': time.time(), 'apply': apply, 'before': before,
                  'poolLimitBytes': MAX_BYTES, 'results': [], 'retained': []}
        paths, retained = candidates(time.monotonic() + 60)
        report['retained'] = retained[:100]
        known = sum(v['bytes'] for v in paths if not v.get('terminal'))
        report['eligibleBytesBefore'] = known
        report['retentionBytesBefore'] = sum(v['bytes'] for v in paths if v.get('terminal'))
        limit = PRESSURE_REMOVALS if pressure else MAX_REMOVALS
        # Retention (count-bounded terminal outputs) first, oldest first; generic
        # caches only while the volume is below its reserve or over the pool cap.
        for row in sorted(paths, key=lambda v: (not v.get('terminal'), v['mtime'])):
            current = disk()
            if not row.get('terminal') and current['freeBytes'] >= current['reserveBytes'] and known <= MAX_BYTES:
                continue
            if len(report['results']) >= limit:
                break
            p = pathlib.Path(row['path'])
            outcome = {'path': str(p), 'estimatedBytes': row['bytes'], **({'family': row['family']} if row.get('family') else {})}
            try:
                if stamp(p) != tuple(row['identity']) or p.resolve() != p:
                    raise Deferred('path-changed')
                references, writer = native_references()
                if writer and not row.get('terminal'):
                    raise Deferred('build-or-package-writer-active')
                scope = p
                generated_root = pathlib.Path.home() / '.aglit-ai/pipelines'
                if generated_root in p.parents:
                    scope = generated_root / p.relative_to(generated_root).parts[0]
                if str(p) in references or str(scope) in references:
                    raise Deferred('active-process-file-or-service')
                if apply:
                    report['intent'] = str(p)
                    persist(report)
                    # Go's immutable download cache uses read-only directories.
                    # Change only this user's directories in declared cache/output.
                    for root, dirs, files in os.walk(p, followlinks=False):
                        s = os.lstat(root)
                        if s.st_uid != os.getuid() or stat.S_ISLNK(s.st_mode):
                            raise Deferred('owner-changed')
                        if not s.st_mode & stat.S_IWUSR:
                            os.chmod(root, s.st_mode | stat.S_IWUSR)
                    if row.get('family') == 'ios-superseded-native-cohort':
                        target = p.parent.parent / ('.retiring-cohort-' + p.name)
                        if target.exists():
                            raise Deferred('retiring-cohort-exists')
                        os.rename(p, target)
                        outcome['retiredAs'] = str(target)
                        p = target
                    large = row.get('family', '').endswith('native-cohort')
                    result = subprocess.run(['/bin/rm', '-rf', '--', str(p)],
                                            capture_output=True, text=True, timeout=1800 if large else 180)
                    if result.returncode or p.exists():
                        raise Deferred('removal-incomplete')
                    outcome['state'] = 'removed'
                else:
                    outcome['state'] = 'would-remove'
                if not row.get('terminal'):
                    known -= row['bytes']
            except (OSError, subprocess.SubprocessError, Deferred) as error:
                outcome['state'] = 'retained'
                outcome['reason'] = str(error) if isinstance(error, Deferred) else 'native-or-filesystem-unavailable'
            report.pop('intent', None)
            report['results'].append(outcome)
            persist(report)
        report['after'] = disk()
        report['netFreeBytes'] = report['after']['freeBytes'] - before['freeBytes']
        report['eligibleBytesAfter'] = known
        report['pressureUnresolved'] = report['after']['freeBytes'] < report['after']['reserveBytes'] or known > MAX_BYTES
        persist(report)
        return report

def install():
    if sys.platform != 'darwin':
        raise Deferred('native-install-platform-unavailable')
    STATE.mkdir(parents=True, exist_ok=True, mode=0o700)
    dest = STATE / 'storage-budget.py'
    source = pathlib.Path(__file__).resolve()
    if source != dest:
        shutil.copy2(source, dest)
    python = sys.executable
    uid = os.getuid()
    domain = 'gui/' + str(uid)
    if subprocess.run(['launchctl', 'print', domain], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode:
        domain = 'user/' + str(uid)
    agent = pathlib.Path.home() / 'Library/LaunchAgents' / (LABEL + '.plist')
    agent.parent.mkdir(parents=True, exist_ok=True)
    value = {'Label': LABEL, 'ProgramArguments': [python, str(dest), '--apply'],
             'StartInterval': 900, 'RunAtLoad': True, 'Nice': 10,
             'LowPriorityIO': True, 'ProcessType': 'Background',
             'StandardOutPath': '/dev/null', 'StandardErrorPath': '/dev/null'}
    subprocess.run(['launchctl', 'bootout', domain + '/' + LABEL], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    with agent.open('wb') as stream:
        plistlib.dump(value, stream)
    os.chmod(agent, 0o600)
    subprocess.run(['launchctl', 'bootstrap', domain, str(agent)], check=True, capture_output=True)
    subprocess.run(['launchctl', 'print', domain + '/' + LABEL], check=True, capture_output=True)
    return {'installed': True, 'version': VERSION, 'domain': domain, 'intervalSeconds': 900,
            'sha256': hashlib.sha256(dest.read_bytes()).hexdigest(), 'statusFile': str(STATE / 'status.json')}

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--install', action='store_true')
    parser.add_argument('--pressure', action='store_true',
                        help='Apply now with a larger removal budget (used before a Pipeline capacity wait)')
    parser.add_argument('--version', action='store_true')
    args = parser.parse_args()
    try:
        if args.version:
            print(json.dumps({'version': VERSION}))
            sys.exit(0)
        print(json.dumps(install() if args.install else collect(args.apply or args.pressure, args.pressure)))
    except (OSError, subprocess.SubprocessError, Deferred) as error:
        value = {'state': 'deferred', 'reason': str(error) if isinstance(error, Deferred) else 'native-or-filesystem-unavailable', 'checkedAt': time.time()}
        with contextlib.suppress(Exception):
            if sys.platform == "darwin":
                persist(value)
        print(json.dumps(value))
        sys.exit(1)
