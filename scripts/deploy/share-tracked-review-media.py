#!/usr/bin/env python3
"""Share identical committed review screenshots using native APFS clones."""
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
import subprocess
import sys
import time
import uuid

sys.dont_write_bytecode = True
PREFIX = 'docs/remote-access/screenshots/'
ENV = {**os.environ, 'GIT_NO_LAZY_FETCH': '1', 'GIT_NO_REPLACE_OBJECTS': '1',
       'GIT_OPTIONAL_LOCKS': '0', 'GIT_TERMINAL_PROMPT': '0'}


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def run(args, data=None, timeout=30):
    p = subprocess.run(args, input=data, capture_output=True, timeout=timeout, env=ENV)
    require(p.returncode == 0 and len(p.stdout) <= 8 * 1024**2,
            'Native command unavailable: ' + args[0])
    return p.stdout


def git(root, *args, data=None):
    return run(['/usr/bin/git', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null',
                '-C', str(root), *args], data).decode().strip()


def stamp(file):
    s = file.lstat()
    require(file.resolve() == file and stat.S_ISREG(s.st_mode) and s.st_nlink == 1
            and s.st_uid == os.getuid() and not s.st_mode & 0o022
            and not s.st_flags, 'Unknown file custody')
    return [s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns,
            s.st_mode, s.st_uid, s.st_gid]


def native_references(root):
    # Explicit CLI source paths occur in this helper and its ancestors. Only
    # those exact PIDs are excluded; siblings, paused owners and watchers remain.
    rows = run(['/bin/ps', '-axo', 'pid=,ppid=,args=']).decode().splitlines()
    processes = {}
    for row in rows:
        p = row.split(None, 2)
        if len(p) == 3:
            processes[int(p[0])] = (int(p[1]), p[2])
    ancestors, pid = set(), os.getpid()
    while pid and pid not in ancestors:
        ancestors.add(pid)
        pid = processes.get(pid, (0, ''))[0]
    require(not any(str(root) in command for pid, (_, command) in processes.items()
                    if pid not in ancestors), 'Native source process reference')
    p = subprocess.run(['/usr/bin/sudo', '-n', '/usr/sbin/lsof', '-nP', '+D', str(root), '-Fp'],
                       capture_output=True, timeout=60)
    require(p.returncode == 1 and not p.stdout.strip() and not p.stderr.strip(),
            'Native source open-file/cwd reference or unavailable inventory')


def fresh_process_references(roots):
    rows = run(['/bin/ps', '-axo', 'pid=,ppid=,args=']).decode().splitlines()
    processes = {}
    for row in rows:
        fields = row.split(None, 2)
        if len(fields) == 3:
            processes[int(fields[0])] = (int(fields[1]), fields[2])
    ancestors, pid = set(), os.getpid()
    while pid and pid not in ancestors:
        ancestors.add(pid)
        pid = processes.get(pid, (0, ''))[0]
    require(not any(any(str(root) in command for root in roots)
                    for pid, (_, command) in processes.items() if pid not in ancestors),
            'Native process reference appeared before replacement')


ARCHIVE_COMMIT = 'd317c55242a88a1b081865623183edbc5d103f6d'
ARCHIVE_PROOF_SHA256 = 'ec59f69e3254167c5c85649e59f569b940c7c05d491f98ad8c96021b18bb65c2'
_archive_guard = None
_archive_binding = None


def archive_source_unpinned(root):
    global _archive_guard
    require(os.path.lexists(Path.home() / '.aglit-ai/pipeline/config.json'),
            'Original Pipeline configuration inventory unavailable')
    if _archive_guard is None:
        spec = importlib.util.spec_from_file_location(
            'review_archive_pins', Path(__file__).with_name('prune-merged-worktrees.py'))
        _archive_guard = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(_archive_guard)
    require(_archive_guard.configured_source_disposition(root) is None,
            'Archived source configuration pin or unavailable inventory')


def archived_review(root, head):
    # One original producer-bound snapshot, never arbitrary directories whose
    # Git discovery silently falls back to the home repository.
    parent = Path('/Users/admin/Documents/Codex/2026-10-03/task-23')
    proof = parent / 'evidence/mike-pr111-managed-artifact-handoff.json'
    require(Path.home() == Path('/Users/admin') and os.getuid() == 501
            and root == parent / 'source' and head == ARCHIVE_COMMIT
            and root.resolve() == root and not os.path.lexists(root / '.git'),
            'Exact original archived review required')
    metadata = root.lstat()
    require(stat.S_ISDIR(metadata.st_mode) and metadata.st_uid == os.getuid()
            and not metadata.st_mode & 0o022, 'Archived source ownership changed')
    before = stamp(proof)
    require(before[2] <= 32768, 'Bounded original archive proof required')
    raw = proof.read_bytes()
    require(hashlib.sha256(raw).hexdigest() == ARCHIVE_PROOF_SHA256
            and stamp(proof) == before
            and json.loads(raw)['reviewedInput']['sourceCommit'] == head,
            'Original archived review provenance changed')
    if _archive_binding is not None:
        require(_archive_binding == [(metadata.st_dev, metadata.st_ino, metadata.st_uid, metadata.st_mode),
                                     stamp(root / 'package.json'), stamp(root / 'pnpm-lock.yaml')],
                'Archived source package custody changed')
    archive_source_unpinned(root)
    return proof


def review_head(root, head, archived=False):
    if archived:
        archived_review(root, head)
        return head
    return git(root, 'rev-parse', 'HEAD')


def repository(root, head, archived=False):
    global _archive_binding
    parent = Path.home() / 'Documents/Codex'
    relative = root.relative_to(parent)
    require(len(relative.parts) >= 3 and re.fullmatch(r'\d{4}-\d{2}-\d{2}', relative.parts[0])
            and re.fullmatch(r'task-\d+', relative.parts[1]) and root.resolve() == root,
            'Exact original review repository required')
    require(root.stat().st_uid == os.getuid() and not root.stat().st_mode & 0o022,
            'Original owned review directory required')
    if archived:
        index = archived_review(root, head)
        repo = Path('/Users/admin/Projects/aglit-ai')
        require(git(repo, 'rev-parse', '--show-toplevel') == str(repo)
                and git(repo, 'rev-parse', '--path-format=absolute', '--git-common-dir') == str(repo / '.git')
                and git(repo, 'cat-file', '-t', head) == 'commit',
                'Original archive recovery repository unavailable')
        # Original package inputs bind this plain export to its retained revision.
        # No home Git index is substituted for a missing checkout index.
        package_stamps = [stamp(root / name) for name in ('package.json', 'pnpm-lock.yaml')]
        for name in ('package.json', 'pnpm-lock.yaml'):
            require(raw_blob(root / name) == git(repo, 'rev-parse', head + ':' + name),
                    'Archived source package inputs changed')
        require(package_stamps == [stamp(root / name) for name in ('package.json', 'pnpm-lock.yaml')],
                'Archived package inputs changed during qualification')
        metadata = root.lstat()
        _archive_binding = [(metadata.st_dev, metadata.st_ino, metadata.st_uid, metadata.st_mode),
                            stamp(root / 'package.json'), stamp(root / 'pnpm-lock.yaml')]
        entries = None
    else:
        repo = root
        require(re.fullmatch('[a-f0-9]{40}', head) and git(root, 'rev-parse', 'HEAD') == head
                and git(root, 'rev-parse', '--show-toplevel') == str(root)
                and git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir') == str(root / '.git')
                and (root / '.git').is_dir() and not (root / '.git').is_symlink(),
                'Original independent repository identity required')
        registry = git(root, 'worktree', 'list', '--porcelain', '-z').split('\0')
        require([x for x in registry if x.startswith('worktree ')] == ['worktree ' + str(root)],
                'Other registered worktree custody is protected')
        entries = {}
        for row in git(root, 'ls-files', '--stage', '-z', '--', PREFIX).split('\0'):
            if not row:
                continue
            metadata, name = row.split('\t', 1)
            mode, blob, stage = metadata.split()
            if mode == '100644' and stage == '0' and name.startswith(PREFIX):
                entries[name] = blob
    tree = {}
    for row in git(repo, 'ls-tree', '-r', '-z', head, '--', PREFIX).split('\0'):
        if row:
            metadata, name = row.split('\t', 1)
            mode, kind, blob = metadata.split()
            if mode == '100644' and kind == 'blob':
                tree[name] = blob
    if archived:
        entries = tree.copy()
    require(len(entries) <= 10000 and len(tree) <= 10000, 'Bounded media inventory exceeded')
    selected = {name: blob for name, blob in entries.items() if tree.get(name) == blob
                and re.fullmatch(r'[A-Za-z0-9_./ -]+', name)
                and Path(name).suffix.lower() in ('.png', '.jpg', '.jpeg', '.webp', '.gif', '.mp4', '.webm', '.mov')}
    ids = sorted(set(selected.values()))
    if ids:
        objects = git(repo, 'cat-file', '--batch-check=%(objectname) %(objecttype)',
                      data=('\n'.join(ids) + '\n').encode()).splitlines()
        require(objects == [oid + ' blob' for oid in ids], 'Local committed recovery objects unavailable')
    if not archived:
        index = Path(git(root, 'rev-parse', '--path-format=absolute', '--git-path', 'index'))
    return selected, index, stamp(index)


def attrs(file):
    # Apple's system Python does not expose Linux's os.listxattr/getxattr API.
    # Native xattr output is compared in memory and never written to the ledger.
    return run(['/usr/bin/xattr', '-lx', str(file)])


def identity(root, name, blob):
    file = root / name
    before = stamp(file)
    require(raw_blob(file) == blob
            and stamp(file) == before, 'Committed media bytes changed')
    require(len(run(['/bin/ls', '-le', str(file)]).splitlines()) == 1, 'ACL-bearing media is protected')
    return before


def raw_blob(file):
    """Git SHA-1 --no-filters identity, without a subprocess for every image."""
    before = stamp(file)
    digest = hashlib.sha1(('blob ' + str(before[2]) + '\0').encode())
    with file.open('rb') as value:
        for block in iter(lambda: value.read(1024 * 1024), b''):
            digest.update(block)
    require(stamp(file) == before, 'Media changed during raw blob hashing')
    return digest.hexdigest()


def free(root):
    s = os.statvfs(root)
    return s.f_bavail * s.f_frsize


def main():
    require(sys.platform == 'darwin', 'Native macOS APFS required')
    # Keep maintenance CPU priority; clear only this child's Darwin background
    # role so its bounded native inspections can actually spawn under load.
    current_nice = os.getpriority(os.PRIO_PROCESS, 0)
    if current_nice < 15:
        os.nice(15 - current_nice)
    os.setpriority(4, 0, 0)
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--donor', required=True)
    p.add_argument('--donor-head', required=True)
    p.add_argument('--target', required=True)
    p.add_argument('--target-head', required=True)
    p.add_argument('--ledger', required=True)
    p.add_argument('--max-files', type=int, default=128)
    p.add_argument('--apply', action='store_true')
    p.add_argument('--archived-target', action='store_true',
                   help='Exact producer-bound task-23 snapshot; target-head is its original revision')
    a = p.parse_args()
    require(1 <= a.max_files <= 6000, 'Invalid bounded media count')
    donor, target, ledger = Path(a.donor), Path(a.target), Path(a.ledger)
    require(donor != target and ledger.is_absolute() and ledger.resolve() == ledger
            and ledger.parent.stat().st_uid == os.getuid()
            and not any((parent / '.git').exists() for parent in ledger.parents),
            'Distinct sources and an owned outside-Git ledger required')
    fd = os.open(ledger, os.O_RDWR | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    s = os.fstat(fd)
    require(stat.S_ISREG(s.st_mode) and s.st_uid == os.getuid() and s.st_nlink == 1
            and not s.st_mode & 0o077 and s.st_size <= 16 * 1024**2, 'Unsafe media ledger')
    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    with os.fdopen(fd, 'r+', encoding='utf8') as log:
        done, pending = {}, {}
        for line in log:
            row = json.loads(line)
            require(row.get('targetRoot') == str(target) and row.get('donorRoot') == str(donor),
                    'Original media ledger belongs to another source pair')
            name = row.get('relative')
            if row.get('action') == 'sharing-media-intent':
                require(name not in pending, 'Incomplete original media intent protected')
                pending[name] = row
            elif row.get('action') == 'shared-apfs-media':
                original = pending.pop(name, None)
                require(original is not None and original.get('blob') == row.get('blob'),
                        'Original media completion has no matching intent')
                done[name] = row
        require(not pending, 'Incomplete original media intent protected')
        def record(row):
            row.update(version=1, at=time.time(), targetRoot=str(target), donorRoot=str(donor))
            log.write(json.dumps(row) + '\n'); log.flush(); os.fsync(log.fileno())
            print(json.dumps(row), flush=True)
        donor_entries, donor_index, donor_index_stamp = repository(donor, a.donor_head)
        target_entries, target_index, target_index_stamp = repository(target, a.target_head, a.archived_target)
        native_references(donor); native_references(target)
        clone = ctypes.CDLL(None, use_errno=True).clonefile
        clone.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int]
        clone.restype = ctypes.c_int
        count, started = 0, time.monotonic()
        for name, blob in sorted(target_entries.items()):
            if donor_entries.get(name) != blob:
                continue
            require(time.monotonic() - started < 600, 'Bounded sharing budget expired')
            source, file = donor / name, target / name
            if not source.exists() or not file.exists():
                continue
            previous = done.get(name)
            if previous and previous['blob'] == blob and stamp(file) == previous['newIdentity']:
                continue
            if count % 128 == 0:
                native_references(donor); native_references(target)
                require(git(donor, 'rev-parse', 'HEAD') == a.donor_head
                        and review_head(target, a.target_head, a.archived_target) == a.target_head
                        and stamp(donor_index) == donor_index_stamp and stamp(target_index) == target_index_stamp,
                        'Review source/index changed')
            try:
                original, source_stamp = identity(target, name, blob), identity(donor, name, blob)
                row = {'relative': name, 'blob': blob, 'logicalBytes': original[2]}
                if not a.apply:
                    record({**row, 'action': 'would-share-apfs-media'})
                    count += 1
                    if count >= a.max_files: break
                    continue
                require(attrs(source) == attrs(file), 'Different native media attributes')
                metadata, attributes = file.stat(), attrs(file)
                temporary = file.with_name('.aglit-media-share-' + str(uuid.uuid4()))
                before_free = free(target)
                try:
                    require(clone(os.fsencode(source), os.fsencode(temporary), 1) == 0,
                            'Native APFS cloning unavailable; no copy fallback')
                    os.chmod(temporary, stat.S_IMODE(metadata.st_mode))
                    os.utime(temporary, ns=(metadata.st_atime_ns, metadata.st_mtime_ns))
                    made = temporary.stat()
                    require((made.st_mode, made.st_uid, made.st_gid, made.st_mtime_ns) ==
                            (metadata.st_mode, metadata.st_uid, metadata.st_gid, metadata.st_mtime_ns)
                            and attrs(temporary) == attributes
                            and raw_blob(temporary) == blob,
                            'Cloned media metadata/content mismatch')
                    require(stamp(source) == source_stamp and stamp(file) == original
                            and stamp(donor_index) == donor_index_stamp and stamp(target_index) == target_index_stamp,
                            'Original media/index changed before replacement')
                    fresh_process_references((donor, target))
                    if a.archived_target:
                        archive_source_unpinned(target)
                    require(stamp(source) == source_stamp and stamp(file) == original,
                            'Original media changed during native admission')
                    with temporary.open('rb') as f: os.fsync(f.fileno())
                    record({**row, 'action': 'sharing-media-intent', 'originalIdentity': original})
                    os.replace(temporary, file)
                    directory = os.open(file.parent, os.O_RDONLY)
                    try: os.fsync(directory)
                    finally: os.close(directory)
                    if raw_blob(file) != blob:
                        raise RuntimeError('Shared media content verification failed; preserve the original intent')
                    record({**row, 'action': 'shared-apfs-media', 'newIdentity': stamp(file),
                            'netFreeBytes': free(target) - before_free})
                finally:
                    if temporary.exists(): temporary.unlink()
                count += 1
                if count >= a.max_files: break
            except (OSError, ValueError, subprocess.SubprocessError) as error:
                record({'relative': name, 'action': 'preserved-media', 'reason': str(error)[:200]})
        require(git(donor, 'rev-parse', 'HEAD') == a.donor_head and review_head(target, a.target_head, a.archived_target) == a.target_head
                and stamp(donor_index) == donor_index_stamp and stamp(target_index) == target_index_stamp,
                'Final source/index custody changed')


if __name__ == '__main__':
    main()
