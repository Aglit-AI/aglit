#!/usr/bin/env python3
"""Share exact tracked generated inputs with APFS CoW; preserve every source path."""
import argparse
import ctypes
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import time
import uuid

FILES = (
    'packages/root-workspace/src/tools/custom_web_google_sheets/action-schemas.generated.json',
    'packages/root-workspace/src/tools/custom_web_google_docs/action-schemas.generated.json',
    'packages/root-workspace/src/tools/custom_web_google_slides/action-schemas.generated.json',
    'packages/root-workspace/src/tools/custom_web_google_sheets/spec.openapi.json',
    'packages/root-workspace/src/tools/custom_web_google_docs/spec.openapi.json',
    'packages/root-workspace/src/tools/custom_web_google_slides/spec.openapi.json',
    'packages/root-workspace/src/tools/generated/action-tool-types.ts',
)

def run(args, timeout=15):
    return subprocess.run(args, capture_output=True, check=True, timeout=timeout).stdout

def git(root, *args):
    return run(['/usr/bin/git', '-C', str(root), *args]).decode().strip()

def stamp(path):
    s = path.lstat()
    if not stat.S_ISREG(s.st_mode) or s.st_nlink != 1 or s.st_uid != os.getuid() or s.st_flags:
        raise ValueError('non-private regular file or native flags')
    if path.resolve() != path:
        raise ValueError('symlink ancestry')
    return (s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns, s.st_mode, s.st_uid, s.st_gid)

def attrs(path):
    return run(['/usr/bin/xattr', '-lx', str(path)])

def identity(root, relative):
    path = root / relative
    before = stamp(path)
    entry = git(root, 'ls-files', '--stage', '--', relative).split()
    if len(entry) != 4 or entry[0] != '100644' or entry[2] != '0':
        raise ValueError('not one tracked non-executable stage')
    digest = git(root, 'hash-object', '--no-filters', '--', str(path))
    if digest != entry[1] or git(root, 'rev-parse', 'HEAD:' + relative) != digest or stamp(path) != before:
        raise ValueError('tracked input changed')
    # ACLs need a separate native migration; never discard one implicitly.
    if len(run(['/bin/ls', '-le', str(path)]).splitlines()) != 1:
        raise ValueError('ACL present')
    return digest, before

def inventory():
    return run(['/bin/ps', '-axo', 'args=']).decode() + run(['/usr/sbin/lsof', '-nP', '-Fpn'], 45).decode()

def free(root):
    s = os.statvfs(root)
    return s.f_bavail * s.f_frsize

def main():
    if sys.platform != 'darwin':
        raise ValueError('native macOS APFS cloning is required')
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--roots-file', required=True, help='JSON list of exact inactive release-tooling sources')
    p.add_argument('--ledger', required=True)
    p.add_argument('--apply', action='store_true')
    p.add_argument('--max-files', type=int, default=1)
    a = p.parse_args()
    parent = Path.home() / 'Projects/aglit-ai-release-pipeline/release-tooling'
    ledger = Path(a.ledger)
    if not ledger.is_absolute() or ledger.resolve() != ledger or ledger.parent.stat().st_uid != os.getuid():
        raise ValueError('ledger must be an owned absolute outside-source path')
    if any((parent / '.git').exists() for parent in ledger.parents):
        raise ValueError('ledger must be outside Git')
    if not 1 <= a.max_files <= 500:
        raise ValueError('invalid bounded file count')
    roots = [Path(v) for v in dict.fromkeys(json.loads(Path(a.roots_file).read_text()))]
    if any(r.parent.parent != parent or r.name != 'source' or r.resolve() != r for r in roots):
        raise ValueError('only exact canonical release-tooling sources are supported')
    if not 2 <= len(roots) <= 128:
        raise ValueError('bounded donor and target inventory required')
    lib = ctypes.CDLL(None, use_errno=True)
    clone = lib.clonefile
    clone.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int]
    clone.restype = ctypes.c_int
    donors = {}
    count = 0
    fd = os.open(ledger, os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    evidence = os.fstat(fd)
    if not stat.S_ISREG(evidence.st_mode) or evidence.st_nlink != 1 or evidence.st_uid != os.getuid() or evidence.st_mode & 0o077:
        os.close(fd)
        raise ValueError('unsafe evidence ledger')
    with os.fdopen(fd, 'a', encoding='utf-8') as log:
        def record(row):
            row['at'] = time.time()
            log.write(json.dumps(row) + '\n'); log.flush(); os.fsync(log.fileno())
            print(json.dumps(row), flush=True)
        for root in roots:
            refs = inventory()
            if str(root) in refs:
                record({'root': str(root), 'action': 'preserved-native-reference'})
                continue
            for relative in FILES:
                target = root / relative
                try:
                    digest, before = identity(root, relative)
                    key = (relative, digest, before[0])
                    if key not in donors:
                        donors[key] = (root, before)
                        continue
                    donor_root, donor_stamp = donors[key]
                    donor = donor_root / relative
                    if stamp(donor) != donor_stamp:
                        raise ValueError('donor changed')
                    if str(root) in refs or str(donor_root) in refs:
                        raise ValueError('native source reference')
                    row = {'path': str(target), 'donor': str(donor), 'blob': digest, 'bytes': before[2], 'action': 'would-share'}
                    if not a.apply:
                        record(row)
                        continue
                    metadata = target.stat()
                    original_attrs = attrs(target)
                    if attrs(donor) != original_attrs:
                        raise ValueError('different native attributes')
                    temporary = target.with_name('.apfs-input-share-' + str(uuid.uuid4()))
                    start = free(root)
                    try:
                        if clone(os.fsencode(donor), os.fsencode(temporary), 1):
                            raise OSError(ctypes.get_errno(), os.strerror(ctypes.get_errno()))
                        os.chmod(temporary, stat.S_IMODE(metadata.st_mode))
                        os.utime(temporary, ns=(metadata.st_atime_ns, metadata.st_mtime_ns))
                        cloned = temporary.stat()
                        if (cloned.st_mode, cloned.st_uid, cloned.st_gid, cloned.st_mtime_ns) != (metadata.st_mode, metadata.st_uid, metadata.st_gid, metadata.st_mtime_ns):
                            raise ValueError('clone metadata mismatch')
                        if git(root, 'hash-object', '--no-filters', '--', str(temporary)) != digest or attrs(temporary) != original_attrs:
                            raise ValueError('clone verification failed')
                        refs = inventory()
                        if str(root) in refs or str(donor_root) in refs:
                            raise ValueError('native reference appeared')
                        if identity(root, relative) != (digest, before) or stamp(donor) != donor_stamp:
                            raise ValueError('input changed before replacement')
                        with temporary.open('rb') as f: os.fsync(f.fileno())
                        record({**row, 'action': 'sharing-intent', 'originalIdentity': before})
                        os.replace(temporary, target)
                        directory_fd = os.open(target.parent, os.O_RDONLY)
                        try: os.fsync(directory_fd)
                        finally: os.close(directory_fd)
                        row.update(action='shared-apfs-extents', netFreeBytes=free(root)-start)
                        if git(root, 'hash-object', '--no-filters', '--', str(target)) != digest:
                            raise RuntimeError('post-replacement digest mismatch')
                    finally:
                        if temporary.exists(): temporary.unlink()
                    record(row)
                    count += 1
                    if count >= a.max_files: return
                except (OSError, ValueError, subprocess.SubprocessError) as error:
                    record({'path': str(target), 'action': 'preserved', 'reason': str(error)})

if __name__ == '__main__': main()
