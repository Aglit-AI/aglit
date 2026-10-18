#!/usr/bin/env python3
"""Preview/apply generated caches in one original legacy checkout; source stays."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import stat
import sys
import time
import uuid

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('cache_native_guards', Path(__file__).with_name('prune-merged-worktrees.py'))
g = importlib.util.module_from_spec(spec)
spec.loader.exec_module(g)
SOURCE = Path('/Users/admin/Projects/aglit-worktrees/iphone-dev-launch-20261004')
HEAD = 'bb1446d80142dd5e7dccc6d2a7e43427b8205c32'
COMMON = Path('/Users/admin/Projects/aglit-ai/.git')
PROOF = Path('/private/var/tmp/agle-disk-recovery-01a14ba7-20261017/legacy-compiler-cache-retention')
TARGETS = {
    'xcode': ('native-build/Build/Intermediates.noindex', 'native-build/ModuleCache.noindex', 'native-build/Index.noindex'),
    'gradle': ('.gradle-local/caches/8.14.3',),
    'android-native-intermediates': tuple('packages/mobile-app/android/app/build/intermediates/' + name
                                         for name in ('cxx', 'merged_native_libs', 'stripped_native_libs')),
    'android-bundle-intermediates': tuple('packages/mobile-app/android/app/build/intermediates/' + name
                                         for name in ('intermediary_bundle', 'module_bundle')),
}


def require(ok, why):
    if not ok:
        raise ValueError(why)


def run(argv, timeout=15, ok=(0,)):
    p = g.run(argv, timeout=timeout, check=False)
    require(p.returncode in ok and not p.stderr.strip(), 'native inventory unavailable: ' + Path(argv[0]).name)
    return p


def stamp(path, directory=False):
    s = path.lstat()
    require(path.resolve() == path and not path.is_symlink() and s.st_uid == 501
            and not s.st_mode & 0o022 and (stat.S_ISDIR(s.st_mode) if directory else stat.S_ISREG(s.st_mode)),
            'original owned generated path required')
    require(not getattr(s, 'st_flags', 0), 'native file flags protected')
    return {k: getattr(s, k) for k in ('st_dev', 'st_ino', 'st_uid', 'st_gid', 'st_mode', 'st_size', 'st_mtime_ns', 'st_ctime_ns')}


def digest(path):
    h = hashlib.sha256()
    with path.open('rb') as f:
        for block in iter(lambda: f.read(1048576), b''):
            h.update(block)
    return h.hexdigest()


def read(path, maximum=65536, private=False):
    before = stamp(path)
    require(before['st_size'] <= maximum and (not private or not before['st_mode'] & 0o077), 'bounded original record required')
    raw = path.read_bytes()
    require(stamp(path) == before, 'producer record changed')
    return raw


def save(path, value, exclusive=False):
    require(not exclusive or not os.path.lexists(path), 'existing audit protected')
    tmp = path.with_name(path.name + '.' + str(uuid.uuid4()) + '.tmp')
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'w') as f:
        json.dump(value, f); f.write('\n'); f.flush(); os.fsync(f.fileno())
    os.replace(tmp, path)
    fd = os.open(path.parent, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def custody():
    require(sys.platform == 'darwin' and os.getuid() == 501 and Path.home() == Path('/Users/admin'), 'original Agle guest account required')
    heavy = json.loads(read(Path.home() / '.aglit-ai/deploy/aglit-ai/.deploy-locks/build.lease/owner.json'))
    owner = int(os.environ.get('AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID', '0'))
    require(heavy['pid'] == owner and heavy['family'] == 'build'
            and heavy['label'] == 'pipeline-legacy-compiler-cache-retention', 'original heavy custody required')
    parent = run(['/bin/ps', '-p', str(os.getppid()), '-o', 'ppid=,args=']).stdout.split(None, 1)
    require(parent[0] == str(owner) and str(Path(__file__).with_suffix('.cjs')) in parent[1], 'original same-source recovery parent required')
    raw = read(Path(os.environ['AGLIT_PIPELINE_RUNNER_CONFIG']), private=True)
    config = json.loads(raw)
    pipeline = Path(config.get('releasePipelineDirectory', str(Path.home() / 'Projects/aglit-ai-release-pipeline')))
    lock = json.loads(read(pipeline / 'shared/.package-store-lock/owner.json', private=True))
    require(lock['pid'] == os.getppid() and lock['jobId'] == 'idle-manual-compiler-cache-retention', 'original store custody required')
    for key in ('repo', 'stateDirectory', 'runnerDependencyRoot', 'compilerDependencyRoot', 'modelProxyCompilerRoot', 'operatorConfigRoot', 'artifactDirectory'):
        if config.get(key):
            p = Path(config[key]).resolve(strict=True)
            require(p != SOURCE and SOURCE not in p.parents, 'configured source/runtime/artifact pin protected')
    return hashlib.sha256(raw).hexdigest()


def source_identity():
    custody()
    stamp(SOURCE, True)
    require(g.git(SOURCE, 'rev-parse', '--path-format=absolute', '--git-common-dir').stdout.strip() == str(COMMON), 'original Git registry changed')
    row = next((v for v in g.worktrees(COMMON.parent) if v['worktree'] == str(SOURCE)), None)
    require(row and row.get('HEAD') == HEAD and 'locked' not in row and 'prunable' not in row
            and row.get('branch', '').startswith('refs/heads/codex/'), 'original registered source protected')
    require(g.git(SOURCE, 'rev-parse', 'HEAD').stdout.strip() == HEAD
            and g.git(COMMON.parent, 'rev-parse', '--verify', row['branch']).stdout.strip() == HEAD, 'original source/ref changed')
    pointer = read(SOURCE / '.git', 4096)
    index = Path(g.git(SOURCE, 'rev-parse', '--path-format=absolute', '--git-path', 'index').stdout.strip())
    index_id = stamp(index)
    require(index_id['st_size'] <= 134217728 and not os.path.lexists(index.with_name('index.lock')), 'original index protected')
    index_sha = digest(index)
    status = g.git(SOURCE, 'status', '--porcelain=v1', '-z', '--untracked-files=normal', timeout=30).stdout
    diff = g.git(SOURCE, '-c', 'diff.autoRefreshIndex=false', 'diff', 'HEAD', '--binary', '--full-index', '--abbrev=40', '--no-ext-diff', '--no-textconv', timeout=30).stdout
    require(stamp(index) == index_id and digest(index) == index_sha and not os.path.lexists(index.with_name('index.lock')), 'read-only source inventory changed index')
    return {'head': HEAD, 'registration': row, 'gitPointerSha256': hashlib.sha256(pointer).hexdigest(),
            'indexIdentity': index_id, 'indexSha256': index_sha,
            'statusSha256': hashlib.sha256(status.encode()).hexdigest(), 'diffSha256': hashlib.sha256(diff.encode()).hexdigest()}


def native():
    custody()
    found = run(['/usr/bin/pgrep', '-f', re.escape(str(SOURCE))], ok=(0, 1))
    ours = {os.getpid(), os.getppid(), int(os.environ['AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID'])}
    require(all(int(v) in ours for v in found.stdout.split()), 'selected source has live command owner')
    opened = run(['/usr/bin/sudo', '-n', '/usr/sbin/lsof', '-nP', '-Fpcuftan', '+D', str(SOURCE)], timeout=90, ok=(0, 1))
    if not opened.stdout.strip():
        require(opened.returncode == 1, 'unknown native reference result')
        return {'sourceReferences': 'none'}
    # Keep the exact watched root and daemon. Only its read-only directory handle
    # outside every selected cache can remain; no cache/cwd/map/file handle is waived.
    lines = opened.stdout.splitlines()
    pids = [v[1:] for v in lines if v.startswith('p') and v[1:].isdigit()]
    require(len(pids) == 1 and len(lines) == 7 and lines[1:3] == ['cwatchman', 'u501']
            and lines[3].startswith('f') and lines[3][1:].isdigit()
            and lines[4:] == ['ar', 'tDIR', 'n' + str(SOURCE)], 'native source/cache owner protected')
    sockets = run(['/usr/bin/sudo', '-n', '/usr/sbin/lsof', '-nP', '-a', '-p', pids[0], '-U', '-Fpcftn'])
    candidate = g.cached_watchman_reference(g.NativeReferences('', opened.stdout + '\n' + sockets.stdout), SOURCE)
    require(candidate is not None, 'exact same-user Watchman peer unavailable')
    with g.ExistingWatchman(candidate) as peer:
        watched = peer.require_idle(SOURCE)
    return {'watchmanPid': candidate['pid'], 'socket': str(candidate['socket']),
            'idleRootWatchPreserved': watched, 'subscriptionsTriggersAndStatesEmpty': True,
            'onlyReadDirectoryHandle': str(SOURCE)}


def producer(kind):
    if kind == 'xcode':
        f = SOURCE / 'native-build/info.plist'; raw = read(f)
        value = plistlib.loads(raw)
        require(value['WorkspacePath'] == str(SOURCE / 'packages/mobile-app/ios/AglitAI.xcworkspace'), 'original Xcode producer mismatch')
    else:
        f = SOURCE / '.gradle-local/caches/CACHEDIR.TAG'; raw = read(f, 4096)
        require(raw.startswith(b'Signature: 8a477f597d28d172789f06886806bc55'), 'original Gradle producer mismatch')
        for pattern in (['-x', 'java'], ['-f', r'org\.gradle\.(launcher|wrapper)|GradleDaemon|GradleWrapperMain']):
            p = run(['/usr/bin/pgrep', *pattern], ok=(0, 1))
            require(p.returncode == 1 and not p.stdout.strip(), 'native Java/Gradle writer protected')
    return {'path': str(f), 'identity': stamp(f), 'sha256': hashlib.sha256(raw).hexdigest()}


def generated_layout(target):
    """Exact measured producer layout, including old roots without ignore rules."""
    names = sorted(p.name for p in target.iterdir())
    require(0 < len(names) <= 4096, 'generated cache layout bound exceeded')
    fixed = {
        'Intermediates.noindex': {'Pods.build', 'XCBuildData', 'EagerLinkingTBDs', 'SwiftExplicitPrecompiledModules',
                                 'AglitAI.build', 'PrecompiledHeaders', 'ExplicitPrecompiledModules'},
        'Index.noindex': {'DataStore'},
        'cxx': {'RelWithDebInfo'},
        'merged_native_libs': {'release'},
        'stripped_native_libs': {'release'},
        'intermediary_bundle': {'release'},
        'module_bundle': {'release'},
        '8.14.3': {'file-changes', 'fileContent', 'gc.properties', 'groovy-dsl', 'dependencies-accessors',
                   'kotlin-dsl', 'javaCompile', 'transforms', 'md-supplier', 'jvms', 'fileHashes', 'md-rule',
                   'generated-gradle-jars'},
    }
    if target.name in fixed:
        require(set(names) == fixed[target.name], 'unknown generated cache entry protected')
    else:
        require(target.name == 'ModuleCache.noindex', 'unknown cache type protected')
        for name in names:
            p = target / name
            require(not p.is_symlink() and (p.is_dir() and re.fullmatch(r'[A-Z0-9]{8,32}', name)
                    or p.is_file() and (name.endswith(('.pcm', '.swiftmodule'))
                                        or name in {'modules.timestamp', 'Session.modulevalidation'})),
                    'unknown module cache entry protected')
    return names


def inspect(kind):
    config_sha = custody()
    identity = source_identity()
    binding = producer(kind)
    targets = []
    for relative in TARGETS[kind]:
        target = SOURCE / relative
        # Require native directory ownership for every ancestor beneath source.
        for p in (target, *list(target.parents)[:len(Path(relative).parts) - 1]):
            stamp(p, True)
        require(not g.git(SOURCE, 'ls-files', '--', relative).stdout, 'tracked cache content protected')
        ignored = g.git(SOURCE, 'check-ignore', '--no-index', '--', relative, check=False)
        require((ignored.returncode == 0 and ignored.stdout.strip() == relative)
                or (ignored.returncode == 1 and not ignored.stdout.strip() and not ignored.stderr.strip()),
                'original generated cache ignore inventory unavailable')
        targets.append({'path': str(target), 'identity': stamp(target, True),
                        'ignoredByGit': ignored.returncode == 0, 'producerLayout': generated_layout(target)})
    proof = native()
    require(source_identity() == identity and producer(kind) == binding and custody() == config_sha, 'source/producer/config changed during preview')
    return {'version': 1, 'kind': kind, 'source': str(SOURCE), 'preservedSource': identity,
            'producer': binding, 'configSha256': config_sha, 'targets': targets}, proof


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--kind', choices=tuple(TARGETS), required=True); p.add_argument('--apply', action='store_true'); args = p.parse_args()
    os.nice(15); os.setpriority(4, 0, 0)
    custody(); require(shutil.rmtree.avoids_symlink_attacks, 'fd-safe native removal required')
    if not PROOF.exists(): PROOF.mkdir(mode=0o700)
    require(not stamp(PROOF, True)['st_mode'] & 0o077, 'private outside-Git audit required')
    root = PROOF / args.kind
    if not root.exists(): root.mkdir(mode=0o700)
    require(not stamp(root, True)['st_mode'] & 0o077, 'private original audit required')
    plan_file, intent = root / 'plan.json', root / 'intent.json'
    require(not os.path.lexists(intent), 'existing retirement intent protected')
    plan, native_proof = inspect(args.kind)
    if not args.apply:
        if plan_file.exists(): require(json.loads(read(plan_file, private=True)) == plan, 'reviewed plan changed')
        else: save(plan_file, plan, True)
        print(json.dumps({'action': 'would-retire-selected-generated-caches', 'plan': str(plan_file), 'targets': plan['targets'], 'native': native_proof})); return
    require(json.loads(read(plan_file, private=True)) == plan, 'original reviewed cache plan changed')
    before = os.statvfs(SOURCE); free_before = before.f_bavail * before.f_frsize
    record = {'version': 1, 'state': 'retiring', 'plan': plan, 'completedTargets': [], 'creatorPid': os.getpid(), 'freeBytesBefore': free_before}
    save(intent, record, True)
    for target in plan['targets']:
        custody(); require(source_identity() == plan['preservedSource'] and producer(args.kind) == plan['producer'], 'preserved source/producer changed')
        proof = native(); path = Path(target['path'])
        require(stamp(path, True) == target['identity'] and generated_layout(path) == target['producerLayout'],
                'selected generated cache changed')
        record.update(deletingTarget=str(path), nativeBeforeRemoval=proof); save(intent, record)
        shutil.rmtree(path)
        require(not os.path.lexists(path), 'cache removal absence unconfirmed')
        record['completedTargets'].append(str(path)); record['deletingTarget'] = None; save(intent, record)
    require(source_identity() == plan['preservedSource'] and producer(args.kind) == plan['producer'], 'preserved source/producer changed after recovery')
    after = os.statvfs(SOURCE); free_after = after.f_bavail * after.f_frsize
    record.update(state='completed', freeBytesAfter=free_after, netFreeBytes=free_after-free_before, completedAt=time.time(), sourcePreserved=True, sourceWatchUntouched=True)
    save(intent, record)
    print(json.dumps({'action': 'retired-selected-generated-caches', 'receipt': str(intent), 'freeBytesBefore': free_before, 'freeBytesAfter': free_after, 'netFreeBytes': free_after-free_before}))


if __name__ == '__main__':
    main()
