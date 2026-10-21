#!/usr/bin/env python3
"""Share seven unchanged tracked inputs only during original tooling creation."""
import argparse
import ctypes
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
spec = importlib.util.spec_from_file_location('inputs', Path(__file__).with_name('share-tooling-inputs.py'))
inputs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(inputs)


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def private_bytes(path):
    st = path.lstat()
    require(stat.S_ISREG(st.st_mode) and st.st_uid == os.getuid() and st.st_nlink == 1
            and not st.st_mode & 0o077 and st.st_size <= 32768 and path.resolve() == path,
            'private original creation evidence required')
    return path.read_bytes()


def manifest(root):
    files = inputs.FILES
    tree = inputs.run(['/usr/bin/git', '--no-optional-locks', '-C', str(root), 'ls-tree', '-z', 'HEAD', '--', *files]).decode()
    index = inputs.run(['/usr/bin/git', '--no-optional-locks', '-C', str(root), 'ls-files', '--stage', '-z', '--', *files]).decode()
    frozen, staged = {}, {}
    for row in tree.split('\0'):
        if row:
            header, relative = row.split('\t', 1)
            mode, kind, blob = header.split()
            if mode == '100644' and kind == 'blob':
                frozen[relative] = blob
    for row in index.split('\0'):
        if row:
            header, relative = row.split('\t', 1)
            mode, blob, stage = header.split()
            if mode == '100644' and stage == '0':
                staged[relative] = blob
    return {relative: blob for relative, blob in frozen.items() if staged.get(relative) == blob}


def no_acl(path):
    require(len(inputs.run(['/bin/ls', '-le', str(path)]).splitlines()) == 1,
            'native ACL needs separate preservation; input unchanged')


def raw_blob(path, deadline=float('inf')):
    before = inputs.stamp(path)
    digest = hashlib.sha1(('blob ' + str(before[2]) + '\0').encode())
    with path.open('rb') as value:
        for block in iter(lambda: value.read(1024 * 1024), b''):
            require(time.monotonic() < deadline, 'fresh input hashing budget exhausted')
            digest.update(block)
    require(inputs.stamp(path) == before, 'input changed during hashing')
    return digest.hexdigest(), before


def inspect_inputs():
    parser = argparse.ArgumentParser(description='Read-only native frozen-input reuse inventory')
    parser.add_argument('--inspect', action='store_true', required=True)
    parser.add_argument('--source', type=Path, required=True)
    parser.add_argument('--donor', type=Path, required=True)
    args = parser.parse_args()
    parent = Path.home() / 'Projects/aglit-ai-release-pipeline/release-tooling'
    require(args.source.parent.parent == parent and args.source.name == 'source'
            and args.source.resolve() == args.source and args.donor.resolve() == args.donor,
            'canonical tooling input inventory required')
    rows = []
    target_manifest, donor_manifest = manifest(args.source), manifest(args.donor)
    for relative in inputs.FILES:
        try:
            no_acl(args.source / relative)
            no_acl(args.donor / relative)
            blob, before = raw_blob(args.source / relative)
            other, stamp = raw_blob(args.donor / relative)
            require(target_manifest.get(relative) == blob and donor_manifest.get(relative) == other,
                    'input differs from frozen index/HEAD')
            require(before[0] == stamp[0] and before[5:8] == stamp[5:8]
                    and inputs.attrs(args.source / relative) == inputs.attrs(args.donor / relative),
                    'different native input metadata')
            rows.append({'path': relative, 'bytes': before[2], 'sameFrozenBlob': blob == other})
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            rows.append({'path': relative, 'preserved': str(error)})
    print(json.dumps({'readOnly': True, 'files': rows,
                      'matchingBytes': sum(r.get('bytes', 0) for r in rows if r.get('sameFrozenBlob'))}))


def inspect_donor():
    require(len(sys.argv) == 3 and sys.argv[1] == '--inspect-donor', 'closed donor inspection request required')
    root = Path(sys.argv[2])
    require(root.is_absolute() and root.resolve() == root, 'canonical donor required')
    frozen = manifest(root)
    available = 0
    for relative in inputs.FILES:
        try:
            inputs.stamp(root / relative)
            require(relative in frozen, 'donor input not frozen')
            available += 1
        except (OSError, ValueError):
            pass
    print(json.dumps({'kind': 'aglit-tooling-donor-availability-v1', 'source': str(root),
                      'expectedFiles': len(inputs.FILES), 'availableFiles': available}))


def main():
    require(sys.platform == 'darwin' and len(sys.argv) == 1, 'native creator pipe required')
    os.nice(15)
    os.setpriority(4, 0, 0)  # Only this owned child: retain nice; avoid inherited Darwin background stalls.
    intent = Path(sys.stdin.read(8193).strip())
    raw = private_bytes(intent)
    v = json.loads(raw)
    require(set(v) == {'version', 'state', 'pid', 'source', 'sha', 'donor', 'lifecycleSha256', 'sourceInode'}
            and v['version'] == 1 and v['state'] == 'sharing' and v['pid'] == os.getppid(),
            'original live creation occurrence required')
    root, donor = Path(v['source']), Path(v['donor'])
    parent = Path.home() / 'Projects/aglit-ai-release-pipeline/release-tooling'
    require(re.fullmatch(r'[a-f0-9]{40}', v['sha']) and root == parent / ('runner-' + v['sha']) / 'source'
            and root.resolve() == root and donor.resolve() == donor and root != donor
            and intent == root.parent / 'fresh-input-sharing.json' and root.stat().st_ino == v['sourceInode'],
            'exact newly registered source required')
    lock = root.parent / '.lifecycle-lock'
    require(lock.is_dir() and not lock.is_symlink() and lock.stat().st_uid == os.getuid(),
            'original registration transaction required')
    life = private_bytes(root.parent / 'lifecycle.json')
    require(hashlib.sha256(life).hexdigest() == v['lifecycleSha256']
            and set(json.loads(life)) == {'version', 'source', 'sha', 'createdAt'}
            and json.loads(life)['source'] == str(root) and json.loads(life)['sha'] == v['sha']
            and inputs.git(root, 'rev-parse', 'HEAD') == v['sha'], 'fresh unfinished lifecycle required')
    index = root / '.git/index'
    index_before = inputs.stamp(index), hashlib.sha256(index.read_bytes()).hexdigest()
    deadline = time.monotonic() + 6
    original_run = inputs.run

    def bounded_run(args, timeout=15):
        remaining = deadline - time.monotonic()
        require(remaining > 0.05, 'fresh input sharing budget exhausted')
        return original_run(args, timeout=min(timeout, 1, remaining))

    inputs.run = bounded_run
    target_manifest, donor_manifest = manifest(root), manifest(donor)

    def guard(native=False):
        require(time.monotonic() + 0.8 < deadline and private_bytes(intent) == raw
                and private_bytes(root.parent / 'lifecycle.json') == life
                and root.stat().st_ino == v['sourceInode'] and lock.is_dir(), 'original creation changed or budget exhausted')
        p = subprocess.run(['/usr/bin/pgrep', '-f', re.escape(str(root))], capture_output=True,
                           text=True, timeout=min(1, deadline - time.monotonic() - 0.5))
        require(p.returncode in (0, 1) and not p.stderr.strip()
                and all(int(pid) in {os.getpid(), os.getppid()} for pid in p.stdout.split()),
                'another native source process is active or unknown')
        if native:
            p = subprocess.run(['/usr/sbin/lsof', '-nP', '+D', str(root)], capture_output=True,
                               text=True, timeout=min(2, deadline - time.monotonic() - 0.5))
            require(p.returncode == 1 and not p.stdout.strip() and not p.stderr.strip(),
                    'another source cwd/open/mapped reference is active or unknown')
        require((inputs.stamp(index), hashlib.sha256(index.read_bytes()).hexdigest()) == index_before,
                'fresh source index changed')

    lib = ctypes.CDLL(None, use_errno=True)
    clone = lib.clonefile
    clone.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int]
    clone.restype = ctypes.c_int
    ledger = root.parent / 'fresh-input-sharing.jsonl'
    fd = os.open(ledger, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    shared = skipped = failed = inspected = 0
    with os.fdopen(fd, 'w') as log:
        def record(row):
            log.write(json.dumps({**row, 'at': time.time()}) + '\n')
            log.flush()
            os.fsync(log.fileno())
        guard(native=True)
        for relative in inputs.FILES:
            inspected += 1
            target, source = root / relative, donor / relative
            temporary, owned_inode = None, None
            try:
                target.lstat()
                source.lstat()
                no_acl(target)
                no_acl(source)
                blob, before = raw_blob(target, deadline)
                donor_blob, donor_before = donor_manifest.get(relative), inputs.stamp(source)
                require(target_manifest.get(relative) == blob, 'target differs from frozen index/HEAD')
                require(blob == donor_blob and before[0] == donor_before[0], 'different frozen input or filesystem')
                require(before[5:8] == donor_before[5:8], 'different original mode or ownership')
                metadata, attrs = target.stat(), inputs.attrs(target)
                require(inputs.attrs(source) == attrs, 'different native attributes')
                guard()
                temporary = target.with_name('.fresh-apfs-input-' + str(uuid.uuid4()))
                if clone(os.fsencode(source), os.fsencode(temporary), 1):
                    raise OSError(ctypes.get_errno(), os.strerror(ctypes.get_errno()))
                owned_inode = temporary.lstat().st_ino
                os.chmod(temporary, stat.S_IMODE(metadata.st_mode))
                os.utime(temporary, ns=(metadata.st_atime_ns, metadata.st_mtime_ns))
                st = temporary.stat()
                no_acl(temporary)
                require((st.st_mode, st.st_uid, st.st_gid, st.st_mtime_ns)
                        == (metadata.st_mode, metadata.st_uid, metadata.st_gid, metadata.st_mtime_ns)
                        and inputs.attrs(temporary) == attrs
                        and raw_blob(temporary, deadline)[0] == blob,
                        'clone bytes or metadata differ')
                guard()
                require(inputs.stamp(target) == before
                        and inputs.stamp(source) == donor_before, 'input changed before replacement')
                with temporary.open('rb') as copied:
                    os.fsync(copied.fileno())
                record({'path': str(target), 'donor': str(source), 'blob': blob,
                        'action': 'sharing-intent', 'originalIdentity': before})
                cloned_identity = inputs.stamp(temporary)
                os.replace(temporary, target)
                directory_fd = os.open(target.parent, os.O_RDONLY)
                try:
                    os.fsync(directory_fd)
                finally:
                    os.close(directory_fd)
                after = inputs.stamp(target)
                if after[:4] + after[5:] != cloned_identity[:4] + cloned_identity[5:]:
                    raise RuntimeError('verified clone identity changed; fresh source must remain unpublished')
                record({'path': str(target), 'blob': blob, 'action': 'shared-apfs-extents'})
                shared += 1
            except (OSError, ValueError, subprocess.SubprocessError) as error:
                if isinstance(error, FileNotFoundError):
                    skipped += 1
                else:
                    failed += 1
                record({'path': str(target), 'action': 'preserved-or-verified-clone', 'reason': str(error)})
            finally:
                if temporary and os.path.lexists(temporary) and temporary.lstat().st_ino == owned_inode:
                    temporary.unlink()
            if time.monotonic() + 0.8 >= deadline:
                break
    require((inputs.stamp(index), hashlib.sha256(index.read_bytes()).hexdigest()) == index_before,
            'source index changed during sharing')
    uninspected = len(inputs.FILES) - inspected
    state = 'shared' if shared == len(inputs.FILES) else 'partial' if shared else 'deferred' if failed or uninspected else 'skipped'
    print(json.dumps({'freshToolingInputs': {'state': state, 'expectedFiles': len(inputs.FILES),
                                            'inspectedFiles': inspected, 'sharedFiles': shared,
                                            'skippedFiles': skipped, 'failedFiles': failed,
                                            'uninspectedFiles': uninspected,
                                            'sourceBytesPreserved': True, 'donorUnmodified': True}}))


if __name__ == '__main__':
    if '--inspect-donor' in sys.argv:
        inspect_donor()
    elif '--inspect' in sys.argv:
        inspect_inputs()
    else:
        main()
