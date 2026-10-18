#!/usr/bin/env python3
"""Retire selected compiled modules from the original failed TestFlight cohort."""
import argparse
import datetime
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
spec = importlib.util.spec_from_file_location('dependency_custody', Path(__file__).with_name('pipeline-failed-candidate-retention.py'))
custody = importlib.util.module_from_spec(spec)
spec.loader.exec_module(custody)
g = custody.guards
HOME = Path('/Users/admin')
STATE = HOME / '.aglit-ai/pipeline'
ARTIFACTS = HOME / '.aglit-ai/purgeable-artifacts'
KINDS = {'ExplicitPrecompiledModules': '.pcm', 'SwiftExplicitPrecompiledModules': '.swiftmodule'}


def require(value, reason):
    if not value:
        raise ValueError(reason)


def regular(path, maximum=None, private=False):
    s = path.lstat()
    require(path.resolve() == path and stat.S_ISREG(s.st_mode) and s.st_uid == os.getuid()
            and s.st_nlink == 1 and not s.st_mode & (0o077 if private else 0o022)
            and (maximum is None or 0 < s.st_size <= maximum), 'Original regular file required')
    return [s.st_dev, s.st_ino, s.st_size, s.st_mode, s.st_uid, s.st_gid, s.st_mtime_ns, s.st_ctime_ns, s.st_flags]


def read(path, maximum=32768, private=True):
    before = regular(path, maximum, private)
    raw = path.read_bytes()
    require(regular(path, maximum, private) == before, 'Private record changed')
    return raw


def save(path, value):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'w') as out:
        json.dump(value, out); out.flush(); os.fsync(out.fileno())
    directory = os.open(path.parent, os.O_RDONLY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)


def digest(path, before):
    require(regular(path) == before, 'Compiler file changed before read')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    h = hashlib.sha256()
    with os.fdopen(fd, 'rb') as inp:
        opened = os.fstat(inp.fileno())
        require([opened.st_dev, opened.st_ino] == before[:2], 'Compiler inode changed')
        for block in iter(lambda: inp.read(1048576), b''):
            h.update(block)
    require(regular(path) == before, 'Compiler file changed during read')
    return h.hexdigest()


def has_attributes(path, before):
    # macOS Python does not expose Linux's os.listxattr. Keep the native query
    # bounded and preserve any attribute or uncertain/changed file identity.
    require(regular(path) == before, 'Compiler file changed before attribute inspection')
    result = g.run(['/usr/bin/xattr', '-s', str(path)], timeout=5)
    require(not result.stderr.strip() and regular(path) == before,
            'Compiler attributes or identity unavailable')
    return bool(result.stdout.strip())


def observation(path):
    raw = read(path, 8192); value = json.loads(raw)
    require(set(value) == {'jobId', 'sha', 'action', 'resourceId', 'status', 'createdAt',
                           'failedUpdatedAt', 'observedAt', 'authority', 'evidence'}, 'Unknown owner observation fields')
    require(value['action'] == 'resource-release' and value['resourceId'] == 'testflight'
            and value['status'] == 'failed' and value['authority'] == 'authenticated-pipeline-ui'
            and isinstance(value['evidence'], str) and 0 < len(value['evidence']) <= 512,
            'Original authenticated failed TestFlight observation required')
    require(custody.LEGACY_RESOURCE_DEPENDENCY_HEADS.get(value['jobId']) == value['sha'], 'Outside original exact recovery cohort')
    require(type(value['observedAt']) in (int, float) and 0 <= time.time() - value['observedAt'] <= 900
            and type(value['createdAt']) is int and type(value['failedUpdatedAt']) is int
            and 0 < value['createdAt'] < value['failedUpdatedAt'] <= value['observedAt'] * 1000 - 48 * 3600000,
            'Fresh terminal owner and original producer window required')
    return value, hashlib.sha256(raw).hexdigest()


def guard(config):
    require(Path(config['stateDirectory']) == STATE
            and os.environ.get('AGLIT_LEGACY_IOS_ARTIFACT_ROOT') == str(ARTIFACTS), 'Original canonical configured storage roots required')
    custody.directory(STATE)
    heavy = json.loads(read(HOME / '.aglit-ai/deploy/aglit-ai/.deploy-locks/build.lease/owner.json', private=False))
    parent = g.run(['/bin/ps', '-p', str(os.getppid()), '-o', 'ppid=,args='], timeout=5).stdout.split(None, 1)
    require(len(parent) == 2 and int(parent[0]) == heavy.get('pid')
            and heavy.get('family') == 'build' and heavy.get('pid') == int(os.environ.get('AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID', '0'))
            and str(Path(__file__).with_suffix('.cjs')) in parent[1], 'Original heavy and collector parent required')
    root = Path(config.get('releasePipelineDirectory', str(HOME / 'Projects/aglit-ai-release-pipeline')))
    owner = json.loads(read(root / 'shared/.package-store-lock/owner.json'))
    require(owner.get('pid') == os.getppid() and owner.get('jobId') == 'idle-legacy-ios-module-retention', 'Original package-store custody required')
    node = g.run(['/bin/ps', '-p', str(os.getppid()), '-o', 'comm='], timeout=5).stdout.strip()
    g.run([node, '-e', 'require(process.argv[1]).assertIdleLanes(process.argv[2])', str(Path(__file__).with_name('pipeline-package-store.cjs')), str(root)], timeout=5)


def source_state(config, value):
    root = STATE.parent / 'pipeline-sources' / value['jobId']
    branch = custody.manual_source_identity(Path(config['repo']), root, value['sha'])
    diff = custody.preserved_source_diff(root)
    staged = g.git(root, '-c', 'diff.autoRefreshIndex=false', 'diff', '--cached', '--binary', '--full-index', '--no-ext-diff', '--no-textconv').stdout
    status = g.git(root, 'status', '--porcelain', '--untracked-files=all').stdout
    return {'branch': branch, 'diffSha256': hashlib.sha256(diff.encode()).hexdigest(),
            'stagedSha256': hashlib.sha256(staged.encode()).hexdigest(), 'statusSha256': hashlib.sha256(status.encode()).hexdigest()}


def closed(job_root, source):
    pattern = re.escape(str(job_root)) + '|' + re.escape(str(source)) + '|' + re.escape(job_root.name)
    p = g.run(['/usr/bin/pgrep', '-f', pattern], timeout=5, check=False)
    allowed = {os.getpid(), os.getppid(), int(os.environ.get('AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID', '0'))}
    require(p.returncode in (0, 1) and not p.stderr.strip()
            and all(pid.isdigit() and int(pid) in allowed for pid in p.stdout.split()), 'Active or unknown job process protected')
    p = g.run(['/usr/sbin/lsof', '-nP', '+D', str(job_root)], timeout=60, check=False)
    require(p.returncode == 1 and not p.stdout.strip() and not p.stderr.strip(), 'Open job output or incomplete native inventory protected')


def inventory(config, value):
    job = ARTIFACTS / 'jobs' / value['jobId']; ios = job / 'outputs/ios'
    for p in (ARTIFACTS, ARTIFACTS / 'jobs', job, job / 'outputs', ios):
        custody.directory(p)
        require(p.stat().st_uid == os.getuid(), 'Original output owner required')
    marker = ios / '.aglit-release-output.json'; before = regular(marker, 1024)
    raw = marker.read_bytes(); m = json.loads(raw)
    require(regular(marker, 1024) == before and set(m) == {'version', 'build', 'createdAt', 'status'}
            and m['status'] == 'reserved' and re.fullmatch(r'\d+\.\d+\.\d+', m['version'])
            and type(m['build']) is int and m['build'] > 0
            and value['createdAt'] * 1000000 <= before[6] <= value['failedUpdatedAt'] * 1000000,
            'Original reserved output producer required')
    require(isinstance(m['createdAt'], str) and len(m['createdAt']) <= 64, 'Original producer timestamp required')
    created = datetime.datetime.fromisoformat(m['createdAt'].replace('Z', '+00:00'))
    require(created.utcoffset() == datetime.timedelta(0)
            and value['createdAt'] <= created.timestamp() * 1000 <= value['failedUpdatedAt'], 'Producer timestamp outside original job')
    base = ios / 'DerivedData/Build/Intermediates.noindex'
    for p in (ios / 'DerivedData', ios / 'DerivedData/Build', base):
        custody.directory(p)
    selected, preserved, directories = [], 0, {}
    for name, suffix in KINDS.items():
        directory = base / name
        if not directory.exists():
            continue
        custody.directory(directory)
        st = directory.stat()
        directories[str(directory)] = [st.st_dev, st.st_ino, st.st_mode, st.st_uid, st.st_gid]
        acl = g.run(['/bin/ls', '-lAe', str(directory)], timeout=10)
        require(not acl.stderr.strip() and not any(re.match(r'\s*\d+:', line) for line in acl.stdout.splitlines()), 'Compiler file ACL protected')
        own_acl = g.run(['/bin/ls', '-lde', str(directory)], timeout=5)
        require(len(own_acl.stdout.splitlines()) == 1 and '+' not in own_acl.stdout.split()[0], 'Compiler directory ACL protected')
        entries = list(directory.iterdir())
        require(len(entries) <= 4096, 'Bounded original module cache required')
        for file in sorted(entries):
            if file.is_symlink() or not file.is_file() or file.suffix != suffix:
                preserved += 1; continue
            stamp = regular(file)
            if not 0 < stamp[2] <= 512 * 1024**2 or stamp[8] != 0 or not value['createdAt'] * 1000000 <= stamp[6] <= value['failedUpdatedAt'] * 1000000:
                preserved += 1; continue
            if has_attributes(file, stamp):
                preserved += 1; continue
            require(stamp[0] == base.stat().st_dev, 'Compiler cache device changed')
            selected.append({'path': str(file), 'identity': stamp, 'sha256': digest(file, stamp)})
    require(len(selected) <= 8192, 'Module selection exceeded bound')
    require(sum(row['identity'][2] for row in selected) <= 8 * 1024**3, 'Compiler byte selection exceeded bound')
    return {'markerIdentity': before, 'markerSha256': hashlib.sha256(raw).hexdigest(), 'files': selected,
            'cacheDirectories': directories, 'preservedEntries': preserved, 'source': source_state(config, value)}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--owner-observation', type=Path, required=True); p.add_argument('--apply', action='store_true'); args = p.parse_args()
    require(sys.platform == 'darwin' and os.getuid() == 501 and Path.home() == HOME, 'Original Agle guest required')
    os.setpriority(os.PRIO_PROCESS, 0, max(15, os.getpriority(os.PRIO_PROCESS, 0))); os.setpriority(4, 0, 0)
    config = json.loads(Path(os.environ['AGLIT_PIPELINE_RUNNER_CONFIG']).read_text())
    require(not any((parent / '.git').exists() for parent in args.owner_observation.absolute().parents), 'Outside-Git owner observation required')
    guard(config); value, proof_sha = observation(args.owner_observation)
    g.git(Path(config['repo']), 'fetch', '--quiet', 'origin', 'refs/heads/master:refs/remotes/origin/master', timeout=120)
    job = ARTIFACTS / 'jobs' / value['jobId']; source = STATE.parent / 'pipeline-sources' / value['jobId']
    # Fresh observation time may advance between preview/apply without changing
    # the original terminal owner or immutable compiler selection.
    owner_identity = {key: item for key, item in value.items() if key not in ('observedAt', 'evidence')}
    closed(job, source); plan = {'version': 1, 'jobId': value['jobId'], 'sha': value['sha'], 'ownerIdentity': owner_identity, **inventory(config, value)}
    evidence = STATE / 'legacy-ios-module-retention'; evidence.mkdir(mode=0o700, exist_ok=True); custody.directory(evidence)
    require(evidence.stat().st_uid == os.getuid() and not evidence.stat().st_mode & 0o077, 'Private original compiler ledger required')
    plan_file = evidence / (value['jobId'] + '.plan.json'); intent = evidence / (value['jobId'] + '.intent.json')
    require(not intent.exists(), 'Prior compiler retirement intent protected')
    if not args.apply:
        if plan_file.exists():
            require(json.loads(read(plan_file, 8 * 1024**2)) == plan, 'Original reviewed compiler plan changed')
        else:
            save(plan_file, plan)
        print(json.dumps({'action': 'would-retire-compiled-modules', 'plan': str(plan_file), 'files': len(plan['files']),
                          'logicalBytes': sum(r['identity'][2] for r in plan['files']), 'preservedEntries': plan['preservedEntries']})); return
    require(json.loads(read(plan_file, 8 * 1024**2)) == plan, 'Reviewed exact compiler selection changed')
    require(plan['files'], 'No qualified compiler modules')
    guard(config); require(observation(args.owner_observation)[1] == proof_sha, 'Owner observation changed'); closed(job, source)
    before = os.statvfs(job); free_before = before.f_bavail * before.f_frsize
    save(intent, {'state': 'retiring', 'planSha256': hashlib.sha256(read(plan_file, 8 * 1024**2)).hexdigest(), 'freeBytesBefore': free_before, 'startedAt': time.time()})
    progress = evidence / (value['jobId'] + '.progress.jsonl')
    fd = os.open(progress, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'w') as out:
        for row in plan['files']:
            file = Path(row['path']); require(regular(file) == row['identity'] and digest(file, row['identity']) == row['sha256'], 'Compiler module changed before unlink')
            parent = file.parent.stat()
            require([parent.st_dev, parent.st_ino, parent.st_mode, parent.st_uid, parent.st_gid] == plan['cacheDirectories'][str(file.parent)], 'Compiler directory replaced')
            out.write(json.dumps({'state': 'unlinking', 'path': str(file), 'identity': row['identity']}) + '\n'); out.flush(); os.fsync(out.fileno())
            file.unlink()
    for parent in {str(Path(row['path']).parent) for row in plan['files']}:
        fd = os.open(parent, os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    require(source_state(config, value) == plan['source'] and observation(args.owner_observation)[1] == proof_sha, 'Preserved source or owner changed')
    require(all(not os.path.lexists(row['path']) for row in plan['files']), 'Module retirement incomplete')
    after = os.statvfs(job); free_after = after.f_bavail * after.f_frsize
    receipt = evidence / (value['jobId'] + '.receipt.json')
    save(receipt, {'state': 'completed', 'jobId': value['jobId'], 'filesRemoved': len(plan['files']), 'sourcePreserved': True,
                   'productsAndArchivesUntouched': True, 'freeBytesBefore': free_before, 'freeBytesAfter': free_after,
                   'netFreeBytes': free_after - free_before, 'completedAt': time.time()})
    print(json.dumps({'action': 'retired-compiled-modules', 'receipt': str(receipt), 'filesRemoved': len(plan['files']), 'netFreeBytes': free_after - free_before}))


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, RuntimeError) as error:
        print(json.dumps({'action': 'deferred', 'reason': str(error) if isinstance(error, ValueError) else type(error).__name__})); sys.exit(75)
