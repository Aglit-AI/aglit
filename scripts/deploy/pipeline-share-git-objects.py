#!/usr/bin/env python3
"""Preserve every packed object while migrating one idle clone to shared Git."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import stat
import struct
import subprocess
import time

ENV = {**os.environ, 'GIT_NO_LAZY_FETCH': '1', 'GIT_TERMINAL_PROMPT': '0',
       'GIT_OPTIONAL_LOCKS': '0', 'GIT_NO_REPLACE_OBJECTS': '1', 'LC_ALL': 'C'}
DEADLINE = time.monotonic() + 1200
ACTIVE_GROUPS = set()


def signal_owned_group(pid, signum):
    if not isinstance(pid, int) or pid <= 1 or pid not in ACTIVE_GROUPS:
        raise ValueError('Original active native process group required')
    try:
        os.killpg(pid, signum)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        # Darwin can return EPERM when a group contains only zombies. Do not
        # confuse closed children with a live group that could not be stopped.
        status = subprocess.run(['/bin/ps', '-axo', 'pgid=,stat='],
                                capture_output=True, text=True, timeout=3)
        rows = [line.split() for line in status.stdout.splitlines()]
        if (status.returncode or status.stderr.strip()
                or any(len(row) != 2 or not row[0].lstrip('-').isdigit() for row in rows)
                or any(int(group) == pid and not state.startswith('Z') for group, state in rows)):
            raise
        return False


def interrupted(signum, _frame):
    for pid in list(ACTIVE_GROUPS):
        signal_owned_group(pid, signal.SIGKILL)
    raise SystemExit(128 + signum)


def run(args, data=None, timeout=20, env=ENV, strict=False):
    timeout = min(timeout, DEADLINE - time.monotonic())
    if timeout <= 0:
        raise ValueError('Bounded migration budget expired; preserve the original intent')
    # Git's verification command owns an index-pack child. A timeout must close
    # that exact process group too, rather than orphaning expensive verification.
    proc = subprocess.Popen(args, stdin=subprocess.PIPE if data is not None else subprocess.DEVNULL,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, start_new_session=True)
    ACTIVE_GROUPS.add(proc.pid)
    try:
        output, error = proc.communicate(input=data, timeout=timeout)
    except subprocess.TimeoutExpired:
        signal_owned_group(proc.pid, signal.SIGTERM)
        try:
            proc.communicate(timeout=5)
        except subprocess.TimeoutExpired:
            signal_owned_group(proc.pid, signal.SIGKILL)
            proc.communicate(timeout=5)
        raise
    finally:
        ACTIVE_GROUPS.discard(proc.pid)
    if proc.returncode or strict and error:
        raise ValueError('Native Git/reference evidence unavailable: ' + args[0])
    if len(output) > 32 * 1024 * 1024:
        raise ValueError('Bounded native evidence exceeded')
    return output


def git(root, *args, data=None, timeout=20, env=ENV):
    return run(['git', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
                '-c', 'diff.autoRefreshIndex=false', '-C', str(root), *args], data, timeout, env)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def identity(p, private=False):
    s = p.lstat()
    if (not stat.S_ISREG(s.st_mode) or p.resolve() != p or s.st_uid != os.getuid()
            or s.st_mode & (0o077 if private else 0o022)):
        raise ValueError('Original regular owned file required')
    return [s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns, s.st_mode, s.st_nlink]


def durable(p, value):
    data = json.dumps(value, sort_keys=True).encode() + b'\n'
    fd = os.open(p, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'wb') as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    sync_directory(p.parent)


def sync_directory(p):
    fd = os.open(p, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def index_objects(p):
    before = identity(p)
    with p.open('rb') as f:
        if f.read(8) != b'\xfftOc\x00\x00\x00\x02':
            raise ValueError('Only original version-two pack indexes supported')
        count = struct.unpack('>256I', f.read(1024))[-1]
        if count > 500000:
            raise ValueError('Bounded pack index exceeded')
        data = f.read(count * 20)
    if len(data) != count * 20 or identity(p) != before:
        raise ValueError('Pack index changed')
    return {data[i:i+20] for i in range(0, len(data), 20)}


def native_idle(source):
    rows = run(['/bin/ps', '-axo', 'pid=,ppid=,args='], strict=True).decode().splitlines()
    parents = {}
    for row in rows:
        m = re.match(r'\s*(\d+)\s+(\d+)\s+(.*)', row)
        if m:
            parents[int(m[1])] = (int(m[2]), m[3])
    ancestors, pid = set(), os.getpid()
    while pid and pid not in ancestors:
        ancestors.add(pid)
        pid = parents.get(pid, (0, ''))[0]
    if any(str(source) in command for pid, (_, command) in parents.items() if pid not in ancestors):
        raise ValueError('Source has native process references')
    opened = run(['/usr/sbin/lsof', '-nP', '-Fpn'], timeout=45, strict=True)
    if len(opened) > 16 * 1024 * 1024:
        raise ValueError('Bounded native file inventory exceeded')
    prefix = b'n' + os.fsencode(source)
    if any(line == prefix or line.startswith(prefix + b'/') for line in opened.splitlines()):
        raise ValueError('Source has native open files or cwd')


def custody(config, source):
    heavy = Path.home() / '.aglit-ai/deploy/aglit-ai/.deploy-locks/build.lease/owner.json'
    identity(heavy)
    owner = json.loads(heavy.read_text())
    parent = os.getppid()
    command = run(['/bin/ps', '-p', str(parent), '-o', 'args=']).decode()
    if ('pipeline-share-git-objects.cjs' not in command or owner['family'] != 'build'
            or int(os.environ.get('AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID', 0)) != owner['pid']):
        raise ValueError('Original heavy lease custody changed')
    root = Path(config.get('releasePipelineDirectory', str(Path.home() / 'Projects/aglit-ai-release-pipeline')))
    store = root / 'shared/.package-store-lock/owner.json'
    identity(store, True)
    if json.loads(store.read_text())['pid'] != parent:
        raise ValueError('Original shared-store lease changed')
    # Other lanes' unresolved locks do not authorize changes to them and do not
    # prevent preservation of this independent source. Keep its own lease idle.
    if source.parent.parent != root / 'release-tooling':
        lane = (source.parent.parent.parent if source.parent.parent.name == 'sources'
                else source.parent.parent if source.parent.name == 'reusable-v1' else source.parent)
        if os.path.lexists(lane / '.build-lock'):
            raise ValueError('Selected lane is occupied or uncertain')
    native_idle(source)


def source_state(source):
    return {key: digest(git(source, *args)) for key, args in {
        'head': ['rev-parse', 'HEAD'], 'refs': ['show-ref'],
        'status': ['status', '--porcelain', '--untracked-files=normal'],
        'diff': ['diff', '--binary', '--full-index', '--abbrev=40', '--no-ext-diff', '--no-textconv', 'HEAD'],
        'indexDiff': ['diff', '--cached', '--binary', '--full-index', '--abbrev=40', '--no-ext-diff', '--no-textconv'],
    }.items()}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    mode = p.add_mutually_exclusive_group(required=True)
    mode.add_argument('--plan', action='store_true')
    mode.add_argument('--apply', action='store_true')
    p.add_argument('--source', required=True)
    p.add_argument('--expected-head', required=True)
    p.add_argument('--config', required=True)
    a = p.parse_args()
    source = Path(a.source)
    config = json.loads(Path(a.config).read_text())
    custody(config, source)
    common = Path(git(config['repo'], 'rev-parse', '--path-format=absolute', '--git-common-dir').decode().strip())
    private = source / '.git/objects/pack'
    canonical = common / 'objects/pack'
    if not (source / '.git').is_dir() or (source / '.git').is_symlink() or private.resolve() != private or canonical.resolve() != canonical:
        raise ValueError('Independent original clone and durable common Git required')
    if git(source, 'rev-parse', 'HEAD').decode().strip() != a.expected_head:
        raise ValueError('Frozen source changed')
    marker = source.parent / 'source-owner.json'
    identity(marker, True)
    if json.loads(marker.read_text()).get('commonDirectory') != str(common):
        raise ValueError('Original shared repository binding required')
    alternate = source / '.git/objects/info/alternates'
    alternate_bytes = alternate.read_bytes() if alternate.exists() else None
    if alternate_bytes not in (None, (str(common / 'objects') + '\n').encode()):
        raise ValueError('Unknown original alternate is protected')
    files = sorted(private.glob('pack-*'))
    if not files or len(files) > 4096 or any(not re.fullmatch(r'pack-[a-f0-9]{40}\.(pack|idx|rev|mtimes|promisor)', f.name) for f in files):
        raise ValueError('Unknown or kept private packs are protected')
    originals = {f.name: identity(f) for f in files}
    indexes = [f for f in files if f.suffix == '.idx']
    if any(not f.with_suffix('.pack').is_file() or not f.with_suffix('.idx').is_file() for f in files):
        raise ValueError('Every original pack sidecar needs a complete indexed pack')
    objects = set()
    for f in indexes:
        if not f.with_suffix('.pack').is_file():
            raise ValueError('Incomplete original pack pair')
        objects.update(index_objects(f))
        if len(objects) > 500000:
            raise ValueError('Bounded source object inventory exceeded')
    missing, coverage = set(objects), []
    candidates = sorted(canonical.glob('*.idx'), key=lambda f: f.with_suffix('.pack').stat().st_size, reverse=True)
    if len(candidates) > 4096:
        raise ValueError('Bounded canonical pack inventory exceeded')
    inspected = 0
    for f in candidates:
        ids = index_objects(f)
        inspected += len(ids)
        if inspected > 10000000 or time.monotonic() >= DEADLINE:
            raise ValueError('Bounded canonical object comparison exceeded')
        covered = missing.intersection(ids)
        if covered:
            coverage.append({'index': str(f), 'identity': identity(f), 'packIdentity': identity(f.with_suffix('.pack'))})
            missing.difference_update(covered)
        if not missing:
            break
    if len(coverage) > 512 or sum(row['packIdentity'][2] for row in coverage) > 16 * 1024**3:
        raise ValueError('Bounded preservation verification exceeded: ' + str(len(coverage)) + ' packs')
    state = source_state(source)
    missing_sizes = git(source, 'cat-file', '--batch-check=%(objectname) %(objectsize)',
                        data=b''.join(o.hex().encode() + b'\n' for o in sorted(missing))).splitlines() if missing else []
    if len(missing_sizes) != len(missing) or any(len(line.split()) != 2 or not line.split()[1].isdigit() for line in missing_sizes):
        raise ValueError('Missing-object write bound unavailable')
    logical_bytes = sum(int(line.split()[1]) for line in missing_sizes)
    plan = {'version': 1, 'collectorSha256': digest(Path(__file__).read_bytes()), 'source': str(source), 'expectedHead': a.expected_head,
            'sourceOwnerSha256': digest(marker.read_bytes()), 'sourceState': state,
            'originalPacks': originals, 'alternate': alternate_bytes.decode() if alternate_bytes else None,
            'packedObjectCount': len(objects), 'objectsSha256': digest(b''.join(sorted(objects))),
            'missing': [o.hex() for o in sorted(missing)], 'missingLogicalBytes': logical_bytes, 'coverage': coverage}
    # Agle's home has its own Git ancestry. Maintenance proofs belong outside it.
    base = Path('/private/var/tmp') / ('aglit-pipeline-maintenance-' + str(os.getuid()))
    base.mkdir(mode=0o700, exist_ok=True)
    if base.resolve() != base or base.stat().st_uid != os.getuid() or base.stat().st_mode & 0o077:
        raise ValueError('Private outside-Git maintenance root required')
    evidence = base / 'shared-git-migration'
    evidence.mkdir(mode=0o700, exist_ok=True)
    if (evidence.resolve() != evidence or evidence.stat().st_uid != os.getuid() or evidence.stat().st_mode & 0o077
            or any((parent / '.git').exists() for parent in evidence.parents)):
        raise ValueError('Private original migration evidence required')
    key = digest(os.fsencode(source))
    plan_file, intent = evidence / (key + '-plan.json'), evidence / (key + '-intent.json')
    legacy_intent = Path(config['stateDirectory']) / 'shared-git-migration' / intent.name
    if intent.exists() or legacy_intent.exists():
        raise ValueError('Interrupted or completed migration intent is protected')
    if a.plan:
        if plan_file.exists():
            if json.loads(plan_file.read_text()) != plan:
                raise ValueError('Original reviewed plan changed; preserve it')
        else:
            durable(plan_file, plan)
        print(json.dumps({'action': 'would-share-git-objects', 'planPath': str(plan_file),
                          'privatePackBytes': sum(v[2] for k, v in originals.items() if k.endswith('.pack')),
                          'objects': len(objects), 'missingObjects': len(missing), 'missingLogicalBytes': logical_bytes,
                          'canonicalPacksToVerify': len(coverage)}))
        return
    identity(plan_file, True)
    if json.loads(plan_file.read_text()) != plan:
        raise ValueError('Reviewed original plan changed')
    custody(config, source)
    before = os.statvfs(source)
    free_before = before.f_bavail * before.f_frsize
    reserve = max(25000000000, config.get('minimumBuildFreeBytes', 0))
    if logical_bytes > 8 * 1024**3 or free_before < reserve + logical_bytes * 1.1 + 32 * 1024**2:
        raise ValueError('Object preservation would cross the existing disk reserve')
    durable(intent, {'state': 'preserving', 'plan': plan, 'freeBytesBefore': free_before})
    original_intent = identity(intent, True)
    # Pin every verified canonical pack; even unreachable original objects survive future GC.
    for row in coverage:
        idx = Path(row['index'])
        keep = idx.with_suffix('.keep')
        if not keep.exists():
            durable(keep, {'kind': 'pipeline-original-object-preservation', 'source': str(source)})
        identity(keep)
        if identity(idx) != row['identity'] or identity(idx.with_suffix('.pack')) != row['packIdentity']:
            raise ValueError('Canonical pack changed before verification')
    git(config['repo'], 'verify-pack', *(row['index'] for row in coverage), timeout=600)
    if missing:
        # Native pack-objects accepts individual IDs, including unreachable objects.
        # No --revs, --thin, GC, fetch, ref rewrite or private source deletion.
        data = b''.join(o.hex().encode() + b'\n' for o in sorted(missing))
        staging = evidence / (key + '-preserved-objects')
        staging.mkdir(mode=0o700)
        if staging.stat().st_dev != canonical.stat().st_dev:
            raise ValueError('Preservation requires the same native filesystem')
        # This transaction publishes exactly pack + index. Git may otherwise
        # inherit pack.writeReverseIndex=true and strand a .rev sidecar here.
        sha = git(source, '-c', 'pack.writeReverseIndex=false', 'pack-objects',
                  '--threads=1', '--no-reuse-delta', '--window=0',
                  str(staging / 'pack'), data=data, timeout=300).decode().strip()
        if not re.fullmatch(r'[a-f0-9]{40}', sha):
            raise ValueError('Original missing-object pack was not sealed')
        staged_index = staging / ('pack-' + sha + '.idx')
        git(source, 'verify-pack', str(staged_index), timeout=300)
        for file in [staged_index, staged_index.with_suffix('.pack')]:
            identity(file)
            with file.open('rb') as f:
                os.fsync(f.fileno())
        idx = canonical / staged_index.name
        keep = idx.with_suffix('.keep')
        if not keep.exists():
            durable(keep, {'kind': 'pipeline-original-object-preservation', 'source': str(source)})
        identity(keep)
        if any(f.suffix == '.promisor' for f in files) and not idx.with_suffix('.promisor').exists():
            fd = os.open(idx.with_suffix('.promisor'), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            os.fsync(fd)
            os.close(fd)
        # The keep marker precedes publication; native links cannot overwrite a
        # concurrent pack. Publish the index last, then retire only our links.
        for file in [staged_index.with_suffix('.pack'), staged_index]:
            target = canonical / file.name
            os.link(file, target, follow_symlinks=False)
            file.unlink()
        # Unknown sidecars defer before private source objects can retire.
        staging.rmdir()
        sync_directory(evidence)
        sync_directory(canonical)
    # Check every original packed ID against the durable repository, without network fallback.
    data = b''.join(o.hex().encode() + b'\n' for o in sorted(objects))
    checked = git(config['repo'], 'cat-file', '--batch-check=%(objectname) %(objecttype)', data=data, timeout=120).splitlines()
    if len(checked) != len(objects) or any(len(line.split()) != 2 or line.split()[1] not in (b'blob', b'tree', b'commit', b'tag') for line in checked):
        raise ValueError('Complete durable object preservation unconfirmed')
    custody(config, source)
    if source_state(source) != state or digest(marker.read_bytes()) != plan['sourceOwnerSha256'] or any(identity(private / name) != stamp for name, stamp in originals.items()):
        raise ValueError('Source or original packs changed')
    if (alternate.read_bytes() if alternate.exists() else None) != alternate_bytes:
        raise ValueError('Original alternate changed')
    if not alternate.exists():
        fd = os.open(alternate, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, 'wb') as f:
            f.write((str(common / 'objects') + '\n').encode())
            f.flush()
            os.fsync(f.fileno())
        sync_directory(alternate.parent)
    for name, stamp in originals.items():
        custody(config, source)
        file = private / name
        if identity(file) != stamp:
            raise ValueError('Original private pack identity changed')
        file.unlink()
        sync_directory(private)
    if source_state(source) != state:
        raise ValueError('Preserved source state verification failed')
    after = os.statvfs(source)
    receipt = {'state': 'completed', 'source': str(source), 'objectsPreserved': len(objects),
               'uniqueObjectsPreserved': len(missing), 'sourceStateUnchanged': True,
               'freeBytesBefore': free_before, 'freeBytesAfter': after.f_bavail * after.f_frsize,
               'netFreeBytes': after.f_bavail * after.f_frsize - free_before}
    receipt_file = evidence / (key + '-receipt.json')
    durable(receipt_file, receipt)
    completed = intent.with_suffix('.completed.tmp')
    durable(completed, {'state': 'completed', 'receiptPath': str(receipt_file),
                        'receiptSha256': digest(receipt_file.read_bytes()), 'planSha256': digest(plan_file.read_bytes())})
    if identity(intent, True) != original_intent:
        raise ValueError('Original intent changed; completed receipt retained')
    os.replace(completed, intent)
    sync_directory(evidence)
    print(json.dumps(receipt))


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGINT, interrupted)
    main()
