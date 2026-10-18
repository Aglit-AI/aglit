#!/usr/bin/env python3
"""Share committed generated inputs in original registered worktrees, preserving paths."""
import argparse
import ctypes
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
import uuid

sys.dont_write_bytecode = True
def module(name, file):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(file))
    value = importlib.util.module_from_spec(spec); spec.loader.exec_module(value)
    return value

m = module('generated_input_metadata', 'share-tracked-review-media.py')
g = module('generated_input_watchman', 'prune-merged-worktrees.py')
require = m.require
COMMON = Path('/Users/admin/Projects/aglit-ai/.git')
SUFFIXES = (
    'custom_web_google_sheets/action-schemas.generated.json',
    'custom_web_google_docs/action-schemas.generated.json',
    'custom_web_google_slides/action-schemas.generated.json',
    'custom_web_google_sheets/spec.openapi.json',
    'custom_web_google_docs/spec.openapi.json',
    'custom_web_google_slides/spec.openapi.json',
    'generated/action-tool-types.ts',
)
NAMES = {f'packages/{prefix}/src/tools/{name}': name
         for prefix in ('default-workspace', 'root-workspace', 'aglit-workspace') for name in SUFFIXES}


def custody():
    require(sys.platform == 'darwin' and Path.home() == Path('/Users/admin') and os.getuid() == 501,
            'Original Agle guest account required')
    parent = int(os.environ.get('AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID', '0'))
    file = Path.home() / '.aglit-ai/deploy/aglit-ai/.deploy-locks/build.lease/owner.json'
    m.stamp(file); owner = json.loads(file.read_bytes())
    command = m.run(['/bin/ps', '-p', str(os.getppid()), '-o', 'args=']).decode()
    require(parent == os.getppid() == owner['pid'] and owner['family'] == 'build'
            and owner['label'] == 'pipeline-registered-input-sharing'
            and str(Path(__file__).with_name('with-heavy-deploy-lease.js')) in command,
            'Original same-source heavy lease required')


def independent_review_common(root):
    require(root.is_absolute() and root.resolve() == root and root.is_dir()
            and root.stat().st_uid == 501 and not root.stat().st_mode & 0o022,
            'Exact owned independent review source required')
    relative = root.relative_to(Path.home() / 'Documents/Codex')
    require(len(relative.parts) == 3
            and re.fullmatch(r'\d{4}-\d{2}-\d{2}', relative.parts[0])
            and re.fullmatch(r'task-\d+', relative.parts[1]),
            'Exact original independent review source required')
    common = root / '.git'
    require(common.is_dir() and not common.is_symlink() and common.stat().st_uid == 501
            and not common.stat().st_mode & 0o022,
            'Original independent Git administration required')
    return common


def registration(root, expected, independent=False):
    require(root != COMMON.parent and root.resolve() == root and root.stat().st_uid == 501
            and not root.stat().st_mode & 0o022, 'Primary, aliased or unknown source protected')
    require(g.configured_source_disposition(root) is None,
            'Configured source or unavailable configuration inventory protected')
    common = COMMON
    if independent:
        common = independent_review_common(root)
    rows = {v['worktree']: v for v in g.worktrees(root if independent else COMMON.parent)}
    require(not independent or len(rows) == 1, 'Other independent registrations protected')
    row = rows.get(str(root))
    require(row == expected and 'locked' not in row and 'prunable' not in row,
            'Original registered source changed or protected')
    require(m.git(root, 'rev-parse', '--show-toplevel') == str(root)
            and m.git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir') == str(common)
            and m.git(root, 'rev-parse', 'HEAD') == row['HEAD'], 'Original source identity changed')
    if not independent:
        pointer = root / '.git'; m.stamp(pointer)
    index = Path(m.git(root, 'rev-parse', '--path-format=absolute', '--git-path', 'index'))
    index_id = m.stamp(index)
    require(index_id[2] < 128 * 1024**2 and not index.with_name('index.lock').exists(), 'Index custody protected')
    return index, index_id, hashlib.sha256(index.read_bytes()).hexdigest()


def entries(root, head):
    result = {}
    for row in m.git(root, 'ls-files', '--stage', '-z', '--', *NAMES).split('\0'):
        if row:
            info, name = row.split('\t', 1); mode, blob, stage = info.split()
            if mode == '100644' and stage == '0' and name in NAMES:
                if m.git(root, 'rev-parse', head + ':' + name) == blob:
                    result[name] = blob
    return result


def native(root):
    m.fresh_process_references((root,))
    p = g.run(['/usr/bin/sudo', '-n', '/usr/sbin/lsof', '-nP', '-Fpcuftan', '+D', str(root)],
              timeout=60, check=False)
    require(not p.stderr.strip(), 'Native source inventory unavailable')
    if p.returncode == 1 and not p.stdout.strip():
        return
    lines = p.stdout.splitlines()
    require(p.returncode == 0 and len(lines) == 7 and lines[0].startswith('p')
            and lines[0][1:].isdigit() and lines[1:3] == ['cwatchman', 'u501']
            and lines[3].startswith('f') and lines[3][1:].isdigit()
            and lines[4:] == ['ar', 'tDIR', 'n' + str(root)], 'Native source owner protected')
    sockets = g.run(['/usr/bin/sudo', '-n', '/usr/sbin/lsof', '-nP', '-a', '-p', lines[0][1:], '-U', '-Fpcftn'],
                    timeout=15, check=False)
    require(sockets.returncode == 0 and not sockets.stderr.strip(), 'Watchman peer unavailable')
    candidate = g.cached_watchman_reference(g.NativeReferences('', p.stdout + '\n' + sockets.stdout), root)
    require(candidate is not None, 'Unknown Watchman custody protected')
    with g.ExistingWatchman(candidate) as peer:
        peer.require_idle(root)
    # Preserve this exact idle read-only root watch; no file, cwd or map is waived.


def main():
    custody()
    os.nice(max(0, 15 - os.getpriority(os.PRIO_PROCESS, 0))); os.setpriority(4, 0, 0)
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--roots-file', type=Path, required=True)
    p.add_argument('--ledger', type=Path, required=True)
    p.add_argument('--independent-review-sources', action='store_true',
                   help='Select exact Documents/Codex source paths and HEADs; preserve every repository')
    p.add_argument('--max-files', type=int, default=14)
    p.add_argument('--apply', action='store_true'); a = p.parse_args()
    require(1 <= a.max_files <= 420, 'Bounded file count required')
    m.stamp(a.roots_file); require(a.roots_file.stat().st_size < 65536, 'Bounded root list required')
    selected = json.loads(a.roots_file.read_text())
    require(isinstance(selected, list), 'Bounded original source list required')
    heads = {}
    if a.independent_review_sources:
        require(2 <= len(selected) <= 8 and all(isinstance(x, dict)
                and set(x) == {'path', 'head'} and isinstance(x['path'], str)
                and isinstance(x['head'], str) and re.fullmatch(r'[a-f0-9]{40}', x['head'])
                for x in selected), 'Exact independent source paths and frozen HEADs required')
        roots = [Path(x['path']) for x in selected]
        heads = {Path(x['path']): x['head'] for x in selected}
    else:
        require(all(isinstance(x, str) for x in selected), 'Original registered source paths required')
        roots = [Path(x) for x in selected]
    require(2 <= len(roots) <= 64 and len(set(roots)) == len(roots), 'Distinct bounded registered sources required')
    if a.independent_review_sources:
        for root in roots:
            independent_review_common(root)
    config = Path.home() / '.aglit-ai/pipeline/config.json'; m.stamp(config)
    raw = config.read_bytes(); require(len(raw) < 1024**2, 'Bounded original configuration required')
    cfg = json.loads(raw)
    pins = [Path(cfg[k]).resolve() for k in ('repo', 'stateDirectory', 'runnerDependencyRoot',
            'compilerDependencyRoot', 'modelProxyCompilerRoot', 'operatorConfigRoot', 'artifactDirectory') if cfg.get(k)]
    registry = {} if a.independent_review_sources else {v['worktree']: v for v in g.worktrees(COMMON.parent)}
    require(a.ledger.is_absolute() and a.ledger.resolve() == a.ledger
            and a.ledger.parent.stat().st_uid == 501
            and not any((q / '.git').exists() for q in a.ledger.parents), 'Owned outside-Git ledger required')
    fd = os.open(a.ledger, os.O_RDWR | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    s = os.fstat(fd); require(stat.S_ISREG(s.st_mode) and s.st_uid == 501 and s.st_nlink == 1
                            and not s.st_mode & 0o077 and s.st_size < 8 * 1024**2, 'Private ledger required')
    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    clone = ctypes.CDLL(None, use_errno=True).clonefile
    clone.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int]; clone.restype = ctypes.c_int
    donors, count, started = {}, 0, time.monotonic()
    with os.fdopen(fd, 'r+', encoding='utf8') as log:
        prior = [json.loads(line) for line in log]
        require(not any(x.get('action') == 'sharing-intent' and not any(
            y.get('action') == 'shared-apfs-extents' and y.get('intentId') == x.get('intentId') for y in prior)
                        for x in prior), 'Incomplete original sharing intent protected')
        done = {x['path']: x for x in prior if x.get('action') == 'shared-apfs-extents'}
        def record(row):
            row.update(version=1, at=time.time()); log.write(json.dumps(row) + '\n')
            log.flush(); os.fsync(log.fileno()); print(json.dumps(row), flush=True)
        for root in roots:
            try:
                custody(); require(config.read_bytes() == raw, 'Configuration changed')
                require(not any(root == q or root in q.parents or q in root.parents for q in pins),
                        'Configured runtime/build source protected')
                if a.independent_review_sources:
                    independent_review_common(root)
                    original = list(g.worktrees(root))
                    require(len(original) == 1 and original[0].get('worktree') == str(root)
                            and original[0].get('HEAD') == heads[root],
                            'Original independent registration or frozen HEAD changed')
                    expected = original[0]
                else:
                    expected = registry.get(str(root)); require(expected, 'Unregistered source protected')
                index, index_id, index_sha = registration(root, expected, a.independent_review_sources); native(root)
                for name, blob in entries(root, expected['HEAD']).items():
                    require(time.monotonic() - started < 600, 'Bounded sharing time expired')
                    file = root / name
                    if not file.exists(): continue
                    original = m.identity(root, name, blob)
                    key = (NAMES[name], blob, original[0])
                    if key not in donors:
                        donors[key] = (root, name, original, index, index_id, expected); continue
                    donor_root, donor_name, donor_id, donor_index, donor_index_id, donor_expected = donors[key]
                    source = donor_root / donor_name
                    if str(file) in done and m.stamp(file) == done[str(file)]['newIdentity']: continue
                    require(m.stamp(source) == donor_id and m.stamp(donor_index) == donor_index_id,
                            'Original donor changed')
                    row = {'path': str(file), 'donor': str(source), 'blob': blob, 'bytes': original[2],
                           'sourceClass': 'independent-review' if a.independent_review_sources else 'registered-worktree',
                           'head': expected['HEAD'], 'donorHead': donor_expected['HEAD']}
                    if not a.apply:
                        record({**row, 'action': 'would-share'}); count += 1
                    else:
                        attrs = m.attrs(file); require(m.attrs(source) == attrs, 'Different native attributes')
                        temporary = file.with_name('.aglit-generated-share-' + str(uuid.uuid4()))
                        before_free = m.free(root); metadata = file.stat()
                        try:
                            require(clone(os.fsencode(source), os.fsencode(temporary), 1) == 0,
                                    'Native clone unavailable; no copy fallback')
                            os.chmod(temporary, stat.S_IMODE(metadata.st_mode))
                            os.utime(temporary, ns=(metadata.st_atime_ns, metadata.st_mtime_ns))
                            made = temporary.stat()
                            require((made.st_mode, made.st_uid, made.st_gid, made.st_mtime_ns) ==
                                    (metadata.st_mode, metadata.st_uid, metadata.st_gid, metadata.st_mtime_ns)
                                    and m.attrs(temporary) == attrs and m.raw_blob(temporary) == blob,
                                    'Cloned metadata or bytes changed')
                            m.fresh_process_references((root, donor_root))
                            opened = g.run(['/usr/bin/sudo', '-n', '/usr/sbin/lsof', '-nP', '-Fpn', str(file), str(source)],
                                           timeout=15, check=False)
                            require(opened.returncode == 1 and not opened.stdout.strip() and not opened.stderr.strip(),
                                    'Native generated-file reference protected')
                            custody(); require(config.read_bytes() == raw, 'Configuration changed')
                            require(registration(root, expected, a.independent_review_sources) == (index, index_id, index_sha)
                                    and registration(donor_root, donor_expected, a.independent_review_sources)[:2] == (donor_index, donor_index_id),
                                    'Registration, lock or original index changed')
                            require(m.stamp(file) == original and m.stamp(source) == donor_id
                                    and m.stamp(index) == index_id and m.stamp(donor_index) == donor_index_id
                                    and m.git(root, 'rev-parse', 'HEAD') == expected['HEAD']
                                    and m.git(donor_root, 'rev-parse', 'HEAD') == donor_expected['HEAD'],
                                    'Source/index changed before replacement')
                            with temporary.open('rb') as f: os.fsync(f.fileno())
                            intent = str(uuid.uuid4()); record({**row, 'action': 'sharing-intent',
                                                             'intentId': intent, 'originalIdentity': original})
                            os.replace(temporary, file)
                            directory = os.open(file.parent, os.O_RDONLY)
                            try: os.fsync(directory)
                            finally: os.close(directory)
                            require(m.raw_blob(file) == blob and m.attrs(file) == attrs, 'Post-clone bytes/attributes changed')
                            record({**row, 'action': 'shared-apfs-extents', 'intentId': intent,
                                    'newIdentity': m.stamp(file), 'netFreeBytes': m.free(root) - before_free})
                            count += 1
                        finally:
                            if temporary.exists(): temporary.unlink()
                    if count >= a.max_files: break
                require(m.stamp(index) == index_id and hashlib.sha256(index.read_bytes()).hexdigest() == index_sha,
                        'Original source index changed')
                record({'source': str(root), 'action': 'source-preserved', 'head': expected['HEAD'],
                        'indexSha256': index_sha})
                if count >= a.max_files: break
            except (ValueError, OSError) as e:
                record({'source': str(root), 'action': 'preserved', 'reason': str(e)})


if __name__ == '__main__': main()
