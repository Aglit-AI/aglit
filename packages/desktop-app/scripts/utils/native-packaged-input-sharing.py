#!/usr/bin/env python3
"""Share fixed, equal-byte inputs in this producer's unsigned App stage only."""
import ctypes
import errno
import hashlib
import json
import os
from pathlib import Path
import stat
import struct
import subprocess
import sys
import time
import uuid

LIB = ctypes.CDLL(None, use_errno=True)
for name, args, result in [
    ('fclonefileat', [ctypes.c_int, ctypes.c_int, ctypes.c_char_p, ctypes.c_int], ctypes.c_int),
    ('renameatx_np', [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint32], ctypes.c_int),
    ('flistxattr', [ctypes.c_int, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_int], ctypes.c_ssize_t),
    ('fgetxattr', [ctypes.c_int, ctypes.c_char_p, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_uint32, ctypes.c_int], ctypes.c_ssize_t),
    ('fremovexattr', [ctypes.c_int, ctypes.c_char_p, ctypes.c_int], ctypes.c_int),
    ('acl_get_fd_np', [ctypes.c_int, ctypes.c_int], ctypes.c_void_p),
    ('acl_to_text', [ctypes.c_void_p, ctypes.POINTER(ctypes.c_ssize_t)], ctypes.c_void_p),
    ('acl_free', [ctypes.c_void_p], ctypes.c_int),
    ('fcopyfile', [ctypes.c_int, ctypes.c_int, ctypes.c_void_p, ctypes.c_uint32], ctypes.c_int),
]:
    function = getattr(LIB, name)
    function.argtypes, function.restype = args, result


class Attrs(ctypes.Structure):
    _fields_ = [('count', ctypes.c_uint16), ('reserved', ctypes.c_uint16)] + [
        (name, ctypes.c_uint32) for name in ('common', 'volume', 'directory', 'file', 'fork')]


def need(value, message):
    if not value:
        raise ValueError(message)


def private(fd):
    attrs, out = Attrs(5, 0, 0x80000000, 0, 0, 0, 8), ctypes.create_string_buffer(64)
    need(LIB.fgetattrlist(fd, ctypes.byref(attrs), out, 64, 0x20) == 0, 'Native private allocation unavailable')
    size, common, _, _, _, fork, value = struct.unpack_from('=I5Iq', out.raw)
    need(size == 32 and common == 0x80000000 and fork == 8 and value >= 0, 'Incomplete private allocation')
    return value


def birth(fd):
    attrs, out = Attrs(5, 0, 0x80000200, 0, 0, 0, 0), ctypes.create_string_buffer(64)
    need(LIB.fgetattrlist(fd, ctypes.byref(attrs), out, 64, 0) == 0, 'Native birth unavailable')
    size, common, _, _, _, fork, sec, ns = struct.unpack_from('=I5Iqq', out.raw)
    need(size == 40 and common == 0x80000200 and fork == 0, 'Incomplete native birth')
    return sec, ns


def set_birth(fd, value):
    attrs = Attrs(5, 0, 0x200, 0, 0, 0, 0)
    value = ctypes.create_string_buffer(struct.pack('=qq', *value))
    need(LIB.fsetattrlist(fd, ctypes.byref(attrs), value, 16, 0) == 0, 'Target birth preservation failed')


def xattr_names(fd):
    count = LIB.flistxattr(fd, None, 0, 0)
    need(0 <= count <= 65536, 'Bounded native metadata required')
    if not count:
        return []
    buf = ctypes.create_string_buffer(count)
    need(LIB.flistxattr(fd, buf, count, 0) == count, 'Native metadata changed')
    names = sorted(n for n in buf.raw.split(b'\0') if n)
    need(len(names) <= 128, 'Native metadata count bound')
    return names


def metadata(fd):
    rows, total = [], 0
    for name in xattr_names(fd):
        size = LIB.fgetxattr(fd, name, None, 0, 0, 0)
        need(0 <= size <= 2 * 1024 ** 2, 'Native attribute byte bound')
        buf = ctypes.create_string_buffer(size)
        need(LIB.fgetxattr(fd, name, buf, size, 0, 0) == size, 'Native attribute changed')
        total += size
        need(total <= 4 * 1024 ** 2, 'Native metadata byte bound')
        rows.append([name.hex(), hashlib.sha512(buf.raw).hexdigest(), size])
    ctypes.set_errno(0)
    acl, error = LIB.acl_get_fd_np(fd, 0x100), ctypes.get_errno()
    need(acl or error == errno.ENOENT, 'Native ACL unavailable')
    acl_hash = None
    if acl:
        length, text = ctypes.c_ssize_t(), None
        try:
            text = LIB.acl_to_text(acl, ctypes.byref(length))
            need(text and 0 <= length.value <= 65536, 'Bounded native ACL required')
            acl_hash = hashlib.sha512(ctypes.string_at(text, length.value)).hexdigest()
        finally:
            if text:
                LIB.acl_free(text)
            LIB.acl_free(acl)
    return {'xattrs': rows, 'aclSha512': acl_hash}


def stamp(s, renamed=False):
    keys = ['st_dev', 'st_ino', 'st_mode', 'st_uid', 'st_gid', 'st_nlink', 'st_size', 'st_mtime_ns', 'st_flags']
    if not renamed:
        keys.append('st_ctime_ns')
    return [str(getattr(s, key)) for key in keys]


def observed(fd, renamed=False):
    return {'identity': stamp(os.fstat(fd), renamed), 'birth': birth(fd), 'metadata': metadata(fd)}


def full_hash(fd, deadline):
    digest = hashlib.sha512()
    os.lseek(fd, 0, os.SEEK_SET)
    for block in iter(lambda: os.read(fd, 1024 * 1024), b''):
        need(time.monotonic() < deadline, 'Native final input sharing deadline')
        digest.update(block)
    return digest.hexdigest()


def canonical_directory(path):
    need(path.is_absolute() and path.resolve() == path, 'Canonical stage directory required')
    value = path.lstat()
    need(stat.S_ISDIR(value.st_mode) and value.st_uid == os.getuid() and not value.st_mode & 0o022,
         'Owned stage directory required')
    return value


def rename_exclusive(before_fd, before, after_fd, after):
    if LIB.renameatx_np(before_fd, os.fsencode(before), after_fd, os.fsencode(after), 4):
        raise OSError(ctypes.get_errno(), 'Exclusive producer-stage rename refused')


def clone_from_fd(source, parent, name):
    if LIB.fclonefileat(source, parent, os.fsencode(name), 4):
        raise OSError(ctypes.get_errno(), 'Forced native packaged-input clone refused')


def share_pair(source, target, deadline, expected_original_sha512=None, expected_source_sha512=None):
    canonical_directory(source.parent)
    parent_before = canonical_directory(target.parent)
    parent = os.open(target.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    donor = old = fresh = stage_fd = intent_fd = None
    stage = None
    claimed = False
    try:
        donor = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        old = os.open(target.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
        ds, ts = os.fstat(donor), os.fstat(old)
        need(all(stat.S_ISREG(s.st_mode) and s.st_uid == os.getuid() and not s.st_flags for s in [ds, ts])
             and ds.st_dev == ts.st_dev == parent_before.st_dev and 0 < ts.st_size <= 2 * 1024 ** 3
             and 0 < ds.st_size <= 2 * 1024 ** 3
             and (ds.st_size == ts.st_size or expected_original_sha512 is not None)
             and ts.st_nlink == 1 and ds.st_ino != ts.st_ino,
             'Separate owned same-volume regular final input required')
        initial_donor, initial_target = observed(donor), observed(old)
        stable_target = observed(old, True)
        parent_invariant = lambda s: [s.st_dev, s.st_ino, s.st_mode, s.st_uid, s.st_gid, s.st_flags]
        def check():
            need(parent_invariant(os.fstat(parent)) == parent_invariant(parent_before)
                 == parent_invariant(target.parent.lstat()) and target.parent.resolve() == target.parent,
                 'Final input parent changed')
            need(observed(donor) == initial_donor and stamp(source.lstat()) == stamp(ds)
                 and source.resolve() == source, 'Final input donor changed')
        def original_named():
            check()
            need(observed(old) == initial_target and stamp(os.stat(target.name, dir_fd=parent, follow_symlinks=False)) == stamp(ts),
                 'Fresh packaged target changed')
        original_named()
        digest = full_hash(donor, deadline)
        original_digest = full_hash(old, deadline)
        need((expected_original_sha512 is None and original_digest == digest)
             or (expected_original_sha512 == original_digest and expected_source_sha512 == digest),
             'Packaged final input bytes differ')
        original_named()
        before = private(old)
        if before == 0 and original_digest == digest:
            return {'state': 'already-shared', 'sha512': digest, 'bytes': ts.st_size, 'privateBeforeBytes': 0, 'privateAfterBytes': 0}
        stage = '.aglit-final-input-cow-' + str(uuid.uuid4())
        os.mkdir(stage, 0o700, dir_fd=parent)
        stage_fd = os.open(stage, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
        need(stat.S_IMODE(os.fstat(stage_fd).st_mode) == 0o700 and metadata(stage_fd)['aclSha512'] is None,
             'Private final input stage required')
        clone_from_fd(donor, stage_fd, 'clone')
        fresh = os.open('clone', os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=stage_fd)
        fs = os.fstat(fresh)
        need(stat.S_ISREG(fs.st_mode) and fs.st_uid == os.getuid() and fs.st_nlink == 1
             and fs.st_dev == ts.st_dev and fs.st_ino not in [ds.st_ino, ts.st_ino], 'Independent native clone required')
        os.fchmod(fresh, stat.S_IMODE(fs.st_mode) | 0o600)
        for name in xattr_names(fresh):
            need(LIB.fremovexattr(fresh, name, 0) == 0, 'Donor metadata removal refused')
        os.fchown(fresh, ts.st_uid, ts.st_gid)
        os.fchmod(fresh, stat.S_IMODE(ts.st_mode))
        need(LIB.fcopyfile(old, fresh, None, 1 | 2 | 4) == 0, 'Native target metadata preservation refused')
        os.utime(fresh, ns=(ts.st_atime_ns, ts.st_mtime_ns))
        set_birth(fresh, initial_target['birth'])
        need(metadata(fresh) == initial_target['metadata'] and birth(fresh) == initial_target['birth']
             and (os.fstat(fresh).st_mode, os.fstat(fresh).st_uid, os.fstat(fresh).st_gid, os.fstat(fresh).st_mtime_ns)
             == (ts.st_mode, ts.st_uid, ts.st_gid, ts.st_mtime_ns) and not os.fstat(fresh).st_flags
             and full_hash(fresh, deadline) == digest and private(fresh) == 0,
             'Native clone bytes, target metadata or sharing differ')
        os.fsync(fresh)
        initial_fresh = observed(fresh, True)
        intent = {'kind': 'aglit-fresh-packaged-input-sharing-v1', 'source': str(source), 'target': str(target),
                  'sha512': digest, 'originalSha512': original_digest, 'donor': initial_donor, 'original': initial_target, 'clone': initial_fresh}
        intent_fd = os.open('intent.json', os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=stage_fd)
        encoded = (json.dumps(intent, sort_keys=True) + '\n').encode()
        need(os.write(intent_fd, encoded) == len(encoded), 'Producer sharing intent incomplete')
        os.fsync(intent_fd)
        intent_identity = stamp(os.fstat(intent_fd))
        os.fsync(stage_fd)
        original_named()
        rename_exclusive(parent, target.name, stage_fd, 'original')
        claimed = True
        os.fsync(parent)
        os.fsync(stage_fd)
        need(observed(old, True) == stable_target
             and stamp(os.stat('original', dir_fd=stage_fd, follow_symlinks=False), True) == stamp(os.fstat(old), True)
             and full_hash(old, deadline) == original_digest, 'Claimed original differs; preserve private stage')
        check()
        need(observed(fresh, True) == initial_fresh, 'Held fresh clone changed')
        rename_exclusive(stage_fd, 'clone', parent, target.name)
        os.fsync(parent)
        os.fsync(stage_fd)
        need(stamp(os.stat(target.name, dir_fd=parent, follow_symlinks=False), True) == stamp(os.fstat(fresh), True)
             and observed(fresh, True) == initial_fresh and private(fresh) == 0
             and observed(old, True) == stable_target, 'Published fresh input changed; preserve original')
        need(stamp(os.stat('original', dir_fd=stage_fd, follow_symlinks=False), True) == stamp(os.fstat(old), True),
             'Held original name changed; preserve private stage')
        os.unlink('original', dir_fd=stage_fd)
        need(os.fstat(old).st_nlink == 0, 'Original producer copy remains linked')
        os.fsync(stage_fd)
        need(stamp(os.stat('intent.json', dir_fd=stage_fd, follow_symlinks=False)) == intent_identity
             == stamp(os.fstat(intent_fd)), 'Owned sharing intent changed')
        os.unlink('intent.json', dir_fd=stage_fd)
        os.fsync(stage_fd)
        os.rmdir(stage, dir_fd=parent)
        os.fsync(parent)
        stage = None
        return {'state': 'native-clone', 'sha512': digest, 'bytes': ds.st_size,
                'privateBeforeBytes': before, 'privateAfterBytes': private(fresh)}
    finally:
        # After an atomic claim, every interruption preserves original bytes and
        # intent inside this failed, unsealed producer stage. Never repair it here.
        try:
            if stage is not None and stage_fd is not None and not claimed:
                names = os.listdir(stage_fd) if stage_fd is not None else []
                if set(names).issubset({'clone', 'intent.json'}):
                    if 'clone' in names and fresh is not None:
                        need(os.stat('clone', dir_fd=stage_fd, follow_symlinks=False).st_ino == os.fstat(fresh).st_ino,
                             'Unknown private clone preserved')
                        os.unlink('clone', dir_fd=stage_fd)
                    if 'intent.json' in names and intent_fd is not None:
                        need(os.stat('intent.json', dir_fd=stage_fd, follow_symlinks=False).st_ino == os.fstat(intent_fd).st_ino,
                             'Unknown sharing intent preserved')
                        os.unlink('intent.json', dir_fd=stage_fd)
                    if not os.listdir(stage_fd):
                        os.rmdir(stage, dir_fd=parent)
        finally:
            for fd in [intent_fd, fresh, old, donor, stage_fd, parent]:
                if fd is not None:
                    os.close(fd)


def original_stage_guard(package_root, app_path):
    """The internal CLI cannot be used as a sealed-App repair command."""
    root = package_root.parent.parent
    reference = json.loads(os.environ['AGLIT_PACKAGE_BUILD_RESERVATION'])
    need(set(reference) == {'evidence', 'id', 'sha256'}, 'Original build reservation required')
    evidence = Path(reference['evidence'])
    capsule = evidence.parent
    need(evidence.name == 'operation.json' and capsule.name == reference['id']
         and capsule.parent.name == '.package-operations-desktop-app', 'Original Desktop capsule required')

    def record(file, expected=None):
        need(file.resolve() == file, 'Canonical original build record required')
        fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        try:
            before = os.fstat(fd)
            need(stat.S_ISREG(before.st_mode) and before.st_uid == os.getuid() and before.st_nlink == 1
                 and not before.st_mode & 0o077 and 0 < before.st_size <= 1024 ** 2, 'Private build record required')
            with os.fdopen(os.dup(fd), 'rb') as reader:
                raw = reader.read(1024 ** 2 + 1)
            need(len(raw) == before.st_size and stamp(before) == stamp(os.fstat(fd)) == stamp(file.lstat())
                 and (expected is None or hashlib.sha256(raw).hexdigest() == expected), 'Original build record changed')
            return json.loads(raw)
        finally:
            os.close(fd)

    def guard():
        operation = record(evidence, reference['sha256'])
        need(operation['kind'] == 'aglit-native-package-build-operation-v1' and operation['version'] == 1
             and operation['id'] == reference['id'] and operation['state'] == 'building'
             and operation['outputLifecycleVersion'] == 1 and operation['packageName'] == 'desktop-app'
             and operation['platform'] == 'mac' and operation['sourceRoot'] == str(root)
             and not os.path.lexists(capsule / 'native-output-custody.json'), 'Unsealed original Desktop producer required')
        allocation = record(capsule / 'allocation.json', operation['allocationSha256'])
        need(allocation['id'] == operation['id'] and allocation['sourceRoot'] == str(root)
             and allocation['capsule'] == str(capsule) and app_path.parent.parent == Path(allocation['outputs']['outputDirectory'])
             and app_path.parent.name in ('mac', 'mac-arm64', 'mac-x64'), 'Exact original App output required')
        execution = record(capsule / 'native-execution/root.json')
        group_id = os.environ['AGLIT_PACKAGE_OUTPUT_GROUP']
        need(str(uuid.UUID(group_id)) == group_id, 'Original native group required')
        group_root = capsule / 'native-execution/groups' / group_id
        group = record(group_root / 'group.json')
        need(execution['state'] == 'spawned' and execution['operationId'] == operation['id']
             and execution['reservationSha256'] == reference['sha256']
             and execution['nonce'] == os.environ['AGLIT_PACKAGE_OUTPUT_EXECUTION_NONCE']
             and group['kind'] == 'aglit-package-native-group-v1' and group['operationId'] == operation['id']
             and group['executionNonce'] == execution['nonce'] and group['id'] == group_id
             and not os.path.lexists(group_root / 'terminal.json') and os.getpgrp() == group['guardian']['pgid'],
             'Original active native package group required')
        result = subprocess.run(['/usr/bin/python3', str(root / 'scripts/deploy/package-output-native-occurrence.py'),
                                 str(group['guardian']['pid'])], capture_output=True, timeout=5)
        need(result.returncode == 0 and not result.stderr and len(result.stdout) <= 4096
             and json.loads(result.stdout) == group['guardian'], 'Original native guardian changed')
    guard()
    return guard


def share_inputs(package_root, app_path, guard=None):
    need(sys.platform == 'darwin', 'Native final input sharing requires Darwin')
    canonical_directory(package_root)
    canonical_directory(app_path)
    need(app_path.name.endswith('.app') and package_root != app_path
         and package_root not in app_path.parents and app_path not in package_root.parents, 'Separate fresh App stage required')
    relatives = ['dist-electron/runtime/node']
    for arch, triple in [('arm64', 'aarch64-apple-darwin'), ('x64', 'x86_64-apple-darwin')]:
        relatives.extend(['node_modules/@anthropic-ai/claude-code-darwin-' + arch + '/claude',
                          'node_modules/@openai/codex-darwin-' + arch + '/vendor/' + triple + '/bin/codex',
                          'node_modules/@openai/codex-darwin-' + arch + '/vendor/' + triple + '/bin/codex-code-mode-host',
                          'node_modules/@ffmpeg-installer/darwin-' + arch + '/ffmpeg'])
    records, total, deadline = [], 0, time.monotonic() + 120
    for layout in ['app', 'app.asar.unpacked']:
        for relative in relatives:
            target = app_path / 'Contents/Resources' / layout / relative
            if not os.path.lexists(target):
                continue
            need(target.resolve() == target, 'Packaged input links preserved')
            source = (package_root / relative).resolve(strict=True)
            total += target.lstat().st_size
            need(total <= 8 * 1024 ** 3 and len(records) < 20, 'Final input sharing bound')
            if guard:
                guard()
            result = share_pair(source, target, deadline)
            if guard:
                guard()
            records.append({'layout': layout, 'relative': relative, **result})
    return {'kind': 'aglit-fresh-packaged-input-sharing-v1', 'version': 1,
            'method': 'native-fclonefileat', 'records': records,
            'transientBuilderCopyAvoided': False, 'sealedExistingAppRepair': False}


if __name__ == '__main__':
    try:
        need(len(sys.argv) == 3, 'Exact package root and fresh App stage required')
        package_root, app_path = Path(sys.argv[1]), Path(sys.argv[2])
        guard = original_stage_guard(package_root, app_path)
        print(json.dumps(share_inputs(package_root, app_path, guard)))
    except (OSError, ValueError, RuntimeError, KeyError, subprocess.TimeoutExpired):
        print(json.dumps({'error': 'native-fresh-packaged-input-sharing-refused'}))
        sys.exit(1)
