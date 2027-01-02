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
VERSION = 12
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
    ('.aglit-ai/pipelines/development/*/metro-tmp/metro-cache', 0, 'idle-metro-cache'),
    # (glob relative to home, keep, family)
    ('.aglit-ai/pipelines/mobile-staging-ios/pipeline-*/*.xcarchive', 2, 'ios-run-archive'),
    ('.aglit-ai/pipelines/mobile-staging-ios/pipeline-*/export*', 2, 'ios-run-export'),
    ('.aglit-ai/pipelines/mobile-staging-ios-retained/*/output', 2, 'ios-superseded-output'),
    # Mike needed three manual cleanups on 2026-11-24 (Demo team setup). Closed-run
    # leftovers untouched for a day, whatever the disk pressure:
    # quarantined copies of a broken reusable build lane,
    ('.aglit-ai/pipelines/*/*/builds/*/reusable-v1.broken-*', 0, 'broken-reusable-lane'),
    ('.aglit-ai/pipelines/*/*/branches/*/builds/*/reusable-v1.broken-*', 0, 'broken-reusable-lane'),
    # source checkouts of finished release operators (their logs and selection stay),
    ('.aglit-ai/pipelines/*/operators/*/source', 0, 'operator-source'),
    # and per-run Android Staging outputs (receipts and logs stay; slots are not matched).
    ('.aglit-ai/pipelines/mobile-staging-android/pipeline-*', 0, 'android-run-output'),
    # Miki, the demo Host and Mac signer, went from 460 GB to 11 GB free by 2026-11-24
    # (Demo team setup). Nothing removed these per-build leftovers:
    # Mac Desktop package payloads. Staging publication deletes its own, but a
    # production-candidate payload (~2.5 GB) stayed after every build whose
    # production step never ran. Keep the newest two complete packages (the
    # package-output-retention.md policy) and anything under three days, or under
    # two hours while the disk is under pressure (Brian, 2026-12-17: four 2.7 GB
    # packages, all within three days, held every Mac step in a capacity wait for
    # over an hour). Receipts, logs and block maps stay beside a payload-retired.json note.
    ('.aglit-ai/pipelines/artifacts/native-packages/github-build-*/artifacts', 2, 'native-package-payload'),
    ('.aglit-ai/purgeable-artifacts/native-packages/github-build-*/artifacts', 2, 'native-package-payload'),
    # Staged npm runtime parts, one folder per commit (~1.3 GB); the published
    # versions' receipts sit beside them and are not matched.
    ('.aglit-ai/pipelines/staging/npm-runtime-mac-staging/staging-native-*', 5, 'staged-runtime-staging'),
    ('.aglit-ai/pipelines/staging/npm-runtime-mac/staging-native-*', 5, 'staged-runtime-production'),
    # Android Rust git checkouts (3.3 GB on Mike); cargo re-creates them from its git db.
    ('.aglit-ai/pipelines/mobile-native-android/cargo-cache/git/checkouts/*', 0, 'cargo-git-checkout'),
    # The source projection of an Android Staging slot whose build never completed
    # (about 6 GB); the builder now removes it on failure, this covers a killed one.
    ('.aglit-ai/pipelines/mobile-staging-android/slot-*/source', 0, 'android-slot-source'),
]
# A match is left alone while this file sits beside it (its build completed and still owns it).
RETENTION_SKIP_BESIDE = {'android-slot-source': 'android-build-completed.json'}
DAY = 86400
# Families removed only after this long without writes (others use QUIET_SECONDS).
RETENTION_MIN_AGE = {'broken-reusable-lane': DAY, 'operator-source': DAY, 'android-run-output': DAY,
                     'native-package-payload': 3 * DAY, 'staged-runtime-staging': DAY,
                     'staged-runtime-production': DAY, 'cargo-git-checkout': DAY}
# Under pressure (a capacity wait's --pressure pass, or below NEAR_FLOOR_BYTES) a
# superseded package beyond the newest two complete ones only needs the normal
# two-hour quiet window. Without this, every candidate built in the last three
# days stays and the capacity wait can never clear.
PRESSURE_MIN_AGE = {'native-package-payload': 2 * 3600}
# Families whose folder stays: only entries not matching this name pattern go.
RETENTION_KEEP_NAMES = {'android-run-output': re.compile(r'\.(?:json|log|env|txt)$'),
                        'native-package-payload': re.compile(r'\.(?:json|ya?ml|log|blockmap)$')}
# A note left where something was retired: (file relative to the matched folder, reason).
RETENTION_NOTE = {
    'operator-source': ('../source-retired.json', 'storage budget: operator source checkout unused for a day; logs kept'),
    'native-package-payload': ('payload-retired.json', 'storage budget: superseded package payload, not among the newest two complete packages; rebuild this commit before promoting it'),
}
# After a pass, less free space than this is reported as lowDiskAlarm and written
# to low-disk-alarm.json. A number of GB in alarm-floor-gb (state folder) overrides it.
ALARM_FLOOR_BYTES = 25 * 1000 ** 3
# ~/.aglit-ai/pipelines/mobile-native-ios is never collected here: its cohorts
# are retired only by scripts/mobile/release-native-inputs.py under build.lock
# (a non-blocking flock, so a collector holding it would fail a real build).
# Size caps with LRU eviction (oldest entry first) for regenerable caches. Each
# cap waits only for its own writer, not for every package manager on the Mac.
CAPS = [
    # (glob of evictable entries, cap bytes, writer pattern in ps argv)
    ('.npm/_cacache', 3 * GIB, r'(?:^|[ /])(?:npm|npx)(?:-cli\.js)?(?:\s|$)'),
    ('Library/Caches/pnpm/v11/metadata*', 1 * GIB, r'(?:^|[ /])pnpm(?:\.c?js)?(?:\s|$)'),
    ('Library/Developer/Xcode/DerivedData/*', 10 * GIB, r'(?:^|[ /])(?:xcodebuild|XCBBuildService|swift-build)(?:\s|$)'),
    ('.gradle/caches/build-cache-*', 2 * GIB, r'[Gg]radle[A-Za-z]*Daemon|(?:^|[ /])gradlew?(?:\s|$)'),
]
# Near the Pipeline build floor (10 GB reserve + 2 GB allowance) the scheduled
# pass uses the pressure removal budget instead of waiting for a capacity wait.
NEAR_FLOOR_BYTES = 15_000_000_000
# Delete once uploaded (Allen, 2026-11-22): the run's own upload journal decides.
# An archive goes once App Store Connect accepted the upload; the ipa/export only
# after TestFlight distribution, because a resumed testflight step re-reads it.
# An uncertain upload keeps its ipa for inspection.
UPLOADED = {'upload-command-succeeded', 'internal-testflight-completed'}
UNCERTAIN = {'upload-starting', 'upload-failed-or-uncertain'}

def upload_phase(run):
    try:
        journal = run / 'pipeline-upload.json'
        if journal.is_symlink() or journal.stat().st_size > 65536:
            return None
        return json.loads(journal.read_text()).get('phase')
    except (OSError, ValueError, AttributeError):
        return None
POOL_VOLUME_DIVISOR = 25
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

def du_bytes(p):
    result = subprocess.run(['/usr/bin/du', '-skx', str(p)], capture_output=True, text=True, timeout=180)
    if result.returncode:
        raise Deferred('native-measure-unavailable')
    return int(result.stdout.split()[0]) * 1024

def capped(home, retained):
    rows = []
    for pattern, cap, writer in CAPS:
        entries = []
        for text in glob.glob(str(home / pattern))[:500]:
            p = pathlib.Path(text)
            try:
                if p.is_symlink() or not p.is_dir() or p.resolve() != p or p.lstat().st_uid != os.getuid():
                    continue
                entries.append({'path': str(p), 'bytes': du_bytes(p), 'mtime': p.stat().st_mtime, 'identity': stamp(p)})
            except (OSError, subprocess.SubprocessError, Deferred):
                retained.append({'path': str(p), 'reason': 'cap-measure-unavailable'})
        total = sum(row['bytes'] for row in entries)
        for row in sorted(entries, key=lambda v: v['mtime']):
            if total <= cap:
                break
            if time.time() - row['mtime'] < QUIET_SECONDS:
                retained.append({'path': row['path'], 'reason': 'recent-writer'})
                continue
            rows.append({**row, 'family': 'cap:' + pattern, 'terminal': True, 'writerPattern': writer})
            total -= row['bytes']
    return rows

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

def closed_artifact_job(outputs):
    manifest = outputs.parent / 'build.json'
    if manifest.resolve(strict=True) != manifest:
        raise Deferred('artifact-job-manifest-linked')
    fd = os.open(manifest, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        before = os.fstat(stream.fileno())
        if not stat.S_ISREG(before.st_mode) or before.st_uid != os.getuid() or before.st_nlink != 1 or not 0 < before.st_size <= 65536:
            raise Deferred('artifact-job-manifest-unavailable')
        data = stream.read(65537)
        after = os.fstat(stream.fileno())
        named = manifest.lstat()
        identity = lambda info: (info.st_dev, info.st_ino, info.st_mode, info.st_uid, info.st_nlink,
                                 info.st_size, info.st_mtime_ns, info.st_ctime_ns)
        if len(data) != before.st_size or identity(before) != identity(after) or identity(after) != identity(named):
            raise Deferred('artifact-job-manifest-changed')
    value = json.loads(data)
    if (not isinstance(value, dict) or value.get('version') != 2 or value.get('jobId') != outputs.parent.name
            or value.get('outputs') != str(outputs) or not re.fullmatch('[0-9a-f]{40}', str(value.get('source')))
            or value.get('finished') is not True or value.get('children') != []
            or value.get('state') not in ('admitted', 'failed')):
        raise Deferred('artifact-job-not-closed')
    candidate = value.get('retainedCandidate')
    if candidate is not None:
        if not isinstance(candidate, str) or not pathlib.Path(candidate).is_absolute():
            raise Deferred('artifact-job-candidate-unknown')
        candidate_path = pathlib.Path(candidate)
        if overlaps_source_pin(outputs, (candidate_path, candidate_path.resolve())):
            raise Deferred('artifact-job-candidate-retained')
    pid = value.get('ownerPid')
    if type(pid) is not int or not 2 <= pid <= 0x7fffffff:
        raise Deferred('artifact-job-owner-unknown')
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return identity(after)
    raise Deferred('artifact-job-owner-active')

def native_package_state(p):
    """State of the original package operation that owns a native-packages payload.

    None when the payload has no readable owner record (legacy layout); callers then
    fall back to plain newest-by-mtime retention for it."""
    try:
        root = p.parent
        owner = root / 'allocation-owner.json'
        if owner.is_symlink() or owner.stat().st_size > 65536:
            return None
        capsule = pathlib.Path(json.loads(owner.read_text())['capsule'])
        if not root.name.startswith('github-build-') or capsule.name != root.name[len('github-build-'):]:
            return None
        operation = capsule / 'operation.json'
        if operation.is_symlink() or operation.stat().st_size > 1048576:
            return None
        value = json.loads(operation.read_text())
        return value.get('state') if value.get('id') == capsule.name and isinstance(value.get('state'), str) else None
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return None

def has_installer(p):
    try:
        return any(c.is_file() and not c.is_symlink() and c.suffix in ('.zip', '.dmg') for c in p.iterdir())
    except OSError:
        return False

def candidates(deadline, pressure=False):
    home = pathlib.Path.home()
    found, retained = [], []
    remaining = [MAX_ENTRIES]
    groups = {}
    artifact_jobs = {}
    # The iOS producer owns its compiler cache and preparation catalog.
    # Keep its warm toolchains and custody records outside generic pruning.
    producer_owned = {home / '.aglit-ai/pipelines/cache' / name
                      for name in ('ios-native-compiler', 'mobile-preparations')}
    native_cohort_root = home / '.aglit-ai/pipelines/mobile-native-ios'
    for pattern, keep in PATTERNS:
        for text in glob.glob(str(home / pattern))[:1000]:
            p = pathlib.Path(text)
            if p in producer_owned or native_cohort_root in p.parents or p == native_cohort_root:
                continue
            if not p.is_dir() or p.is_symlink() or p.resolve() != p or p.name.lower() in PROTECTED:
                continue
            parent = home / "Library/Developer/Xcode/Archives" if pattern.endswith("*.xcarchive") else p.parent
            groups.setdefault((parent, keep), []).append(p)
    # Only terminal, producer-owned job scratch is eligible. Keep manifests,
    # final candidates, publication receipts, source and dependency lanes.
    for manifest in list((home / '.aglit-ai/pipelines/artifacts/jobs').glob('*/build.json'))[:1000]:
        try:
            p = manifest.parent / 'outputs'
            if p.is_dir():
                artifact_jobs[p] = closed_artifact_job(p)
                groups.setdefault((manifest.parent, 0), []).append(p)
        except (OSError, ValueError, Deferred):
            continue
    for pattern, keep, family in RETENTION:
        for text in glob.glob(str(home / pattern))[:1000]:
            p = pathlib.Path(text)
            if p.is_dir() and not p.is_symlink() and p.resolve() == p:
                beside = RETENTION_SKIP_BESIDE.get(family)
                if beside and (p.parent / beside).exists():
                    continue
                keep_names = RETENTION_KEEP_NAMES.get(family)
                # A folder already reduced to its receipts and logs has nothing left to collect.
                if keep_names and all(keep_names.search(child.name) and child.is_file() for child in p.iterdir()):
                    continue
                groups.setdefault((family, keep), []).append(p)
    capped_rows = capped(home, retained)
    found.extend(capped_rows)
    visited = {pathlib.Path(row['path']) for row in capped_rows}
    families = {family for _, _, family in RETENTION}
    for (parent, keep), items in groups.items():
        terminal = parent in families
        complete = 0
        for index, p in enumerate(sorted(set(items), key=lambda v: v.stat().st_mtime, reverse=True)):
            if p in visited:
                continue
            visited.add(p)
            phase = upload_phase(p.parent) if parent in ('ios-run-archive', 'ios-run-export') else None
            if parent == 'ios-run-export' and phase in UNCERTAIN:
                retained.append({'path': str(p), 'reason': 'upload-outcome-uncertain'})
                continue
            uploaded = phase == 'internal-testflight-completed' or parent == 'ios-run-archive' and phase in UPLOADED
            if parent == 'native-package-payload':
                # Only complete packages count toward the newest two. A build still
                # running keeps its payload; a failed or partial one does not push
                # a usable package out of the kept pair.
                state = native_package_state(p)
                if state not in (None, 'built', 'build-attention'):
                    retained.append({'path': str(p), 'reason': 'package-operation-active'})
                    continue
                if state != 'build-attention' and has_installer(p):
                    complete += 1
                    if complete <= keep:
                        retained.append({'path': str(p), 'reason': 'newest-release'})
                        continue
            elif index < keep and not uploaded:
                retained.append({'path': str(p), 'reason': 'newest-release'})
                continue
            try:
                if p.lstat().st_uid != os.getuid() or p.resolve() != p:
                    raise Deferred('owner-or-path')
                row = measure(p, deadline, remaining, generated=terminal)
                if p in artifact_jobs:
                    row['artifactJobIdentity'] = artifact_jobs[p]
                if terminal:
                    row.update(family=parent, terminal=True, **({'uploadPhase': phase} if phase else {}))
                min_age = RETENTION_MIN_AGE.get(parent, QUIET_SECONDS)
                if pressure:
                    min_age = min(min_age, PRESSURE_MIN_AGE.get(parent, min_age))
                if time.time() - row['mtime'] < min_age and not uploaded:
                    retained.append({'path': str(p), 'reason': 'recent-writer'})
                    continue
                found.append(row)
            except (OSError, Deferred) as error:
                retained.append({'path': str(p), 'reason': str(error) if isinstance(error, Deferred) else 'filesystem-unavailable'})
                if time.monotonic() > deadline or remaining[0] < 0:
                    return found, retained
    return found, retained

def source_pins():
    try:
        raw = os.environ.get('AGLIT_STORAGE_PROTECTED_SOURCE_ROOTS', '[]')
        if len(raw.encode('utf-8')) > 16000:
            raise ValueError
        roots = json.loads(raw)
        if not isinstance(roots, list) or len(roots) > 128 or any(
                not isinstance(root, str) or '\0' in root or not pathlib.Path(root).is_absolute() for root in roots):
            raise ValueError
        return tuple(pathlib.Path(str(pathlib.Path(root).resolve()).casefold()) for root in roots)
    except (OSError, RuntimeError, ValueError):
        raise Deferred('invalid-source-pins') from None

def overlaps_source_pin(candidate, pins):
    candidate = pathlib.Path(str(candidate).casefold())
    pins = (pathlib.Path(str(pin).casefold()) for pin in pins)
    return any(pin == candidate or pin in candidate.parents or candidate in pin.parents for pin in pins)

# The capacity check precedes the iOS producer, so its own next-build cleanup
# cannot run when an interrupted build is what exhausted the volume.
IOS_HELPER_SHA = 'cb6a59c58c1b3fba97d17cbd778ee6f3f2fe13aee34cb11dd947df49b4f1a9dc'


def ios_pressure(report, apply, pins):
    cache = pathlib.Path.home() / '.aglit-ai/pipelines/mobile-native-ios'
    if not cache.is_dir() or report['before']['freeBytes'] >= 25_000_000_000:
        return
    try:
        helper = STATE / 'release-native-inputs.py'
        if helper.resolve() != helper or helper.stat().st_uid != os.getuid():
            raise Deferred('native-helper-unavailable')
        data = helper.read_bytes()
        if hashlib.sha256(data).hexdigest() != IOS_HELPER_SHA:
            raise Deferred('native-helper-changed')
        producer = {'__name__': 'storage_native_inputs', '__file__': str(helper)}
        exec(compile(data, str(helper), 'exec'), producer)
        cohorts = cache / 'cohorts'
        for p in [cache, cohorts, cache / 'build.lock', cache / 'owner.json']:
            if p.resolve() != p or p.stat().st_uid != os.getuid():
                raise Deferred('native-cache-owner')
        if json.loads((cache / 'owner.json').read_text()) != {'owner': producer['OWNER']}:
            raise Deferred('native-cache-owner')
        with (cache / 'build.lock').open('r+') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            for p in sorted(cohorts.iterdir())[:12]:
                if (not re.fullmatch('[0-9a-f]{64}', p.name) or p.resolve() != p or
                        (p / 'manifest.json').exists() or (p / 'manifest.json').is_symlink() or
                        (p / 'owner.json').is_symlink() or (p / 'consumers').is_symlink() or
                        ((p / 'consumers').exists() and any((p / 'consumers').iterdir())) or
                        overlaps_source_pin(p, pins) or not producer['closed_incomplete_cohort'](p)):
                    continue
                if time.time() - max(x.lstat().st_mtime for x in [p, *p.glob('*.process.json')]) < QUIET_SECONDS:
                    continue
                size = du_bytes(p)
                references, _ = native_references()
                if str(p) in references or not producer['closed_incomplete_cohort'](p):
                    continue
                if apply:
                    report['intent'] = str(p)
                    persist(report)
                    producer['retire_closed_incomplete_cohort'](p)
                    report.pop('intent', None)
                report['results'].append({'family': 'closed-incomplete-ios', 'path': str(p),
                                          'estimatedBytes': size, 'state': 'removed' if apply else 'would-remove'})
                break
    except (OSError, ValueError, RuntimeError, Deferred, subprocess.SubprocessError) as error:
        report['iosDeferred'] = type(error).__name__


def collect(apply, pressure=False):
    if sys.platform != "darwin":
        raise Deferred("native-platform-unavailable")
    pins = source_pins()
    STATE.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (STATE / 'run.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return {'state': 'already-running'}
        before = disk()
        pool_limit = before['totalBytes'] // POOL_VOLUME_DIVISOR
        report = {'version': VERSION, 'pressure': pressure, 'checkedAt': time.time(), 'apply': apply, 'before': before,
                  'poolLimitBytes': pool_limit, 'results': [], 'retained': []}
        if before['freeBytes'] < NEAR_FLOOR_BYTES:
            pressure = report['pressure'] = True
        ios_pressure(report, apply, pins)
        paths, retained = candidates(time.monotonic() + 60, pressure)
        unpinned = []
        for row in paths:
            if overlaps_source_pin(pathlib.Path(row['path']), pins):
                retained.append({'path': row['path'], 'reason': 'active-source-pin'})
            else:
                unpinned.append(row)
        paths = unpinned
        report['retained'] = retained[:100]
        known = sum(v['bytes'] for v in paths if not v.get('terminal'))
        report['eligibleBytesBefore'] = known
        report['retentionBytesBefore'] = sum(v['bytes'] for v in paths if v.get('terminal'))
        limit = PRESSURE_REMOVALS if pressure else MAX_REMOVALS
        # Retention (count-bounded terminal outputs) first, oldest first; generic
        # caches only while the volume is below its reserve or over the pool cap.
        for row in sorted(paths, key=lambda v: (not v.get('terminal'), v['mtime'])):
            current = disk()
            if not row.get('terminal') and current['freeBytes'] >= current['reserveBytes'] and known <= pool_limit:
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
                if row.get('writerPattern') and re.search(row['writerPattern'], references, re.MULTILINE):
                    raise Deferred('cache-writer-active')
                scope = p
                generated_root = pathlib.Path.home() / '.aglit-ai/pipelines'
                if row.get('family') == 'idle-metro-cache':
                    scope = p.parent.parent
                elif row.get('family') == 'native-package-payload':
                    # One package's own github-build-<id> folder: a build or upload
                    # of the current package must not hold every superseded one.
                    scope = p.parent
                elif generated_root in p.parents:
                    scope = generated_root / p.relative_to(generated_root).parts[0]
                if str(p) in references or str(scope) in references:
                    raise Deferred('active-process-file-or-service')
                if 'artifactJobIdentity' in row and closed_artifact_job(p) != row['artifactJobIdentity']:
                    raise Deferred('artifact-job-manifest-changed')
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
                    keep_names = RETENTION_KEEP_NAMES.get(row.get('family'))
                    targets = [c for c in p.iterdir() if not (keep_names.search(c.name) and c.is_file())] if keep_names else [p]
                    for target in targets:
                        result = subprocess.run(['/bin/rm', '-rf', '--', str(target)],
                                                capture_output=True, text=True, timeout=180)
                        if result.returncode or target.exists() or target.is_symlink():
                            raise Deferred('removal-incomplete')
                    note = RETENTION_NOTE.get(row.get('family'))
                    if note:
                        # Leave a note beside what was kept, so a later reader can say why it is gone.
                        (p / note[0]).resolve().write_text(json.dumps({
                            'retiredAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
                            'reason': note[1]}) + '\n')
                    outcome['state'] = 'removed'
                else:
                    outcome['state'] = 'would-remove'
                if not row.get('terminal'):
                    known -= row['bytes']
            except (OSError, ValueError, subprocess.SubprocessError, Deferred) as error:
                outcome['state'] = 'retained'
                outcome['reason'] = str(error) if isinstance(error, Deferred) else 'native-or-filesystem-unavailable'
            report.pop('intent', None)
            report['results'].append(outcome)
            persist(report)
        report['after'] = disk()
        report['netFreeBytes'] = report['after']['freeBytes'] - before['freeBytes']
        report['eligibleBytesAfter'] = known
        report['pressureUnresolved'] = report['after']['freeBytes'] < report['after']['reserveBytes'] or known > pool_limit
        floor = ALARM_FLOOR_BYTES
        with contextlib.suppress(OSError, ValueError):
            floor = int(float((STATE / 'alarm-floor-gb').read_text().strip()) * 1000 ** 3)
        alarm = STATE / 'low-disk-alarm.json'
        if report['after']['freeBytes'] < floor:
            # Read by device health; never fail a pass because the note could not be written.
            report['lowDiskAlarm'] = {'freeBytes': report['after']['freeBytes'], 'floorBytes': floor}
            with contextlib.suppress(OSError):
                since = json.loads(alarm.read_text()).get('since') if alarm.exists() else None
                alarm.write_text(json.dumps({'kind': 'aglit-low-disk-alarm-v1', 'since': since or report['checkedAt'],
                                             'checkedAt': report['checkedAt'], **report['lowDiskAlarm']}) + '\n')
        else:
            with contextlib.suppress(OSError):
                alarm.unlink()
        persist(report)
        return report

def install():
    if sys.platform != 'darwin':
        raise Deferred('native-install-platform-unavailable')
    STATE.mkdir(parents=True, exist_ok=True, mode=0o700)
    dest = STATE / 'storage-budget.py'
    source = pathlib.Path(__file__).resolve()
    if source != dest:
        helper = source.parents[1] / 'mobile/release-native-inputs.py'
        if helper.is_file() and hashlib.sha256(helper.read_bytes()).hexdigest() == IOS_HELPER_SHA:
            with tempfile.NamedTemporaryFile(dir=STATE, delete=False) as staged:
                staged.write(helper.read_bytes())
            os.replace(staged.name, STATE / 'release-native-inputs.py')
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
