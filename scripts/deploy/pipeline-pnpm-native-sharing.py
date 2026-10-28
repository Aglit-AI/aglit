#!/usr/bin/env python3
"""Share byte-identical pnpm CAS payload; never remove or reinstall a graph.

Called by the existing store-lock owner before admitting dependencies. Unknown,
modified and metadata-bearing payload is preserved and counted. Byte-identical
CAS hardlinks are detached into separate CoW inodes before admission.
"""
import ctypes
import errno
import hashlib
import json
import os
from pathlib import Path
import re
import selectors
import signal
import stat
import struct
import subprocess
import sys
import time
import uuid

sys.dont_write_bytecode = True
LIB = ctypes.CDLL(None, use_errno=True)
STOP = False


def require(ok, message):
    if not ok:
        raise ValueError(message)


def stop(*_):
    global STOP
    STOP = True


class Attrs(ctypes.Structure):
    _fields_ = [('count', ctypes.c_uint16), ('reserved', ctypes.c_uint16)] + [
        (name, ctypes.c_uint32) for name in ('common', 'volume', 'directory', 'file', 'fork')]


def private(fd):
    attrs, out = Attrs(5, 0, 0x80000000, 0, 0, 0, 8), ctypes.create_string_buffer(64)
    require(LIB.fgetattrlist(fd, ctypes.byref(attrs), out, 64, 0x20) == 0,
            'Native private allocation unavailable; original payload preserved')
    size, common, _, _, _, fork, value = struct.unpack_from('=I5Iq', out.raw)
    require(size == 32 and common == 0x80000000 and fork == 8 and value >= 0,
            'Incomplete native allocation attributes')
    return value


LIB.flistxattr.argtypes = [ctypes.c_int, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_int]
LIB.flistxattr.restype = ctypes.c_ssize_t
LIB.acl_get_fd_np.argtypes = [ctypes.c_int, ctypes.c_int]
LIB.acl_get_fd_np.restype = ctypes.c_void_p
LIB.acl_free.argtypes = [ctypes.c_void_p]
LIB.fclonefileat.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_char_p, ctypes.c_int]
LIB.fclonefileat.restype = ctypes.c_int


def plain(fd):
    # Metadata-bearing files need separate explicit preservation, not silent loss.
    count = LIB.flistxattr(fd, None, 0, 0)
    require(count >= 0, 'Native xattr inventory unavailable')
    ctypes.set_errno(0)
    acl = LIB.acl_get_fd_np(fd, 0x100)  # ACL_TYPE_EXTENDED
    error = ctypes.get_errno()
    if acl:
        LIB.acl_free(acl)
    require(acl or error == errno.ENOENT, 'Native ACL inventory unavailable')
    return count == 0 and not acl


def stamp(s):
    # dev is local to this run only; persistent custody uses the volume UUID.
    return [str(s.st_ino), s.st_size, s.st_mode, s.st_uid, s.st_gid,
            s.st_nlink, s.st_mtime_ns, s.st_ctime_ns, s.st_flags]


def full_hash(fd):
    digest = hashlib.sha512()
    os.lseek(fd, 0, os.SEEK_SET)
    for block in iter(lambda: os.read(fd, 1024 * 1024), b''):
        require(not STOP and time.monotonic() < DEADLINE, 'Sharing stopped; original bytes preserved')
        digest.update(block)
    return digest.hexdigest()


def birth(fd):
    attrs, out = Attrs(5, 0, 0x80000200, 0, 0, 0, 0), ctypes.create_string_buffer(64)
    require(LIB.fgetattrlist(fd, ctypes.byref(attrs), out, 64, 0) == 0,
            'Native creation time unavailable')
    size, common, _, _, _, fork, sec, ns = struct.unpack_from('=I5Iqq', out.raw)
    require(size == 40 and common == 0x80000200 and fork == 0, 'Incomplete creation time')
    return sec, ns


def set_birth(fd, value):
    attrs = Attrs(5, 0, 0x200, 0, 0, 0, 0)
    buf = ctypes.create_string_buffer(struct.pack('=qq', *value))
    require(LIB.fsetattrlist(fd, ctypes.byref(attrs), buf, 16, 0) == 0,
            'Creation time preservation failed')


def canonical(path, directory=True):
    require(path.is_absolute() and path.resolve() == path, 'Canonical original path required')
    s = path.lstat()
    require((stat.S_ISDIR(s.st_mode) if directory else stat.S_ISREG(s.st_mode))
            and s.st_uid == os.getuid() and not s.st_mode & 0o022,
            'Owned original path required')
    return s


def private_file(path, maximum):
    canonical(path, False)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        s = os.fstat(fd)
        require(s.st_nlink == 1 and not s.st_mode & 0o077 and 0 < s.st_size <= maximum,
                'Private original evidence required')
        value = os.read(fd, maximum + 1)
        require(stamp(os.fstat(fd)) == stamp(s) and path.lstat().st_ino == s.st_ino,
                'Original evidence changed')
        return value
    finally:
        os.close(fd)


def capture(args, timeout, maximum, env=None):
    # Drain both pipes with a hard byte bound, and always join the exact native
    # child, including cancellation and incomplete native-inventory outcomes.
    process = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env)
    buffers, limit = [bytearray(), bytearray()], min(DEADLINE, time.monotonic() + timeout)
    selector = selectors.DefaultSelector()
    try:
        selector.register(process.stdout, selectors.EVENT_READ, 0)
        selector.register(process.stderr, selectors.EVENT_READ, 1)
        while selector.get_map():
            require(not STOP and time.monotonic() < limit, 'Native inventory stopped or timed out')
            for key, _ in selector.select(min(0.2, max(0, limit - time.monotonic()))):
                block = os.read(key.fileobj.fileno(), 65536)
                if not block:
                    selector.unregister(key.fileobj)
                else:
                    buffers[key.data].extend(block)
                    require(sum(map(len, buffers)) <= maximum, 'Native inventory byte bound reached')
        code = process.wait(timeout=max(0.1, limit - time.monotonic()))
        return subprocess.CompletedProcess(args, code, bytes(buffers[0]), bytes(buffers[1]))
    finally:
        selector.close()
        if process.poll() is None:
            process.kill()
        process.wait()
        process.stdout.close()
        process.stderr.close()


def native_closed(root):
    # Whole native process/file inventory, bounded in time and bytes. No +D walk.
    p = capture(['/bin/ps', '-axo', 'pid=,ppid=,command='], 10, 8 * 1024**2)
    require(p.returncode == 0, 'Native process inventory failed')
    require(not p.stderr and len(p.stdout) < 8 * 1024**2, 'Native process inventory incomplete')
    rows = {}
    for line in p.stdout.decode().splitlines():
        pid, parent, command = line.strip().split(None, 2)
        rows[int(pid)] = (int(parent), command)
    ancestors, pid = {os.getpid()}, os.getppid()
    while pid > 0 and pid not in ancestors:
        ancestors.add(pid)
        require(pid in rows, 'Native ancestor inventory incomplete')
        pid = rows[pid][0]
    for pid, (_, command) in rows.items():
        require(pid in ancestors or str(root) not in command, 'Other native graph process protected')
    p = capture(['/usr/sbin/lsof', '-nP', '-Fpn'], 45, 64 * 1024**2)
    require(p.returncode == 0 and not p.stderr and len(p.stdout) < 64 * 1024**2,
            'Native open-reference inventory incomplete')
    pid = None
    for line in p.stdout.decode(errors='strict').splitlines():
        if line.startswith('p'):
            pid = int(line[1:])
        elif line.startswith('n'):
            name = line[1:]
            require(pid in ancestors or not (name == str(root) or name.startswith(str(root) + '/')),
                    'Other native graph cwd/open/mapping protected')


def main():
    global DEADLINE
    resume_only = len(sys.argv) == 3 and sys.argv[2] == '--resume-only'
    require(sys.platform == 'darwin' and (len(sys.argv) == 2 or resume_only),
            'Original native importer invocation required')
    signal.signal(signal.SIGINT, stop)
    signal.signal(signal.SIGTERM, stop)
    DEADLINE = time.monotonic() + 540
    config_path = Path(sys.argv[1])
    raw = private_file(config_path, 16384)
    v = json.loads(raw)
    user_cas = v.get('version') == 2
    require(set(v) == {'version', 'pid', 'jobId', 'source', 'revision', 'modules', 'store'} | ({'userCas'} if user_cas else set())
            and v['version'] in (1, 2) and v['pid'] == os.getppid()
            and re.fullmatch(r'[A-Za-z0-9._-]{1,128}', v['jobId'])
            and re.fullmatch(r'[a-f0-9]{40}', v['revision']), 'Original importer identity required')
    source, modules, store = (Path(v[n]) for n in ('source', 'modules', 'store'))
    canonical(source)
    canonical(modules)
    canonical(store)
    require(store.name == 'package-store' and store.parent.name == 'shared'
            and modules.name == 'node_modules' and modules.is_relative_to(source)
            and not source.is_relative_to(store) and not store.is_relative_to(source),
            'Confined original source graph and canonical package store required')
    # Only the canonical root, a frozen workspace package, or the host projection.
    rel = modules.relative_to(source).parts
    workspace_graph = (len(rel) == 3 and rel[0] == 'packages' and rel[2] == 'node_modules'
                       and re.fullmatch(r'[a-z0-9][a-z0-9._-]*', rel[1]))
    require(rel == ('node_modules',) or workspace_graph
            or len(rel) == 4 and rel[:2] == ('node_modules', '.pipeline-host-projects')
            and re.fullmatch(r'[a-f0-9]{64}', rel[2]), 'Canonical dependency graph required')
    if workspace_graph:
        project = source / 'packages' / rel[1]
        canonical(source / 'packages')
        canonical(project)
        manifest = project / 'package.json'
        canonical(manifest, False)
        require(manifest.stat().st_nlink == 1 and 0 < manifest.stat().st_size <= 1024**2,
                'Bounded original workspace manifest required')
        original_manifest = manifest.read_bytes()
        frozen = capture(['/usr/bin/git', '-C', str(source), 'show',
                          v['revision'] + ':packages/' + rel[1] + '/package.json'], 15, 1024**2,
                         env={**os.environ, 'GIT_NO_LAZY_FETCH': '1', 'GIT_OPTIONAL_LOCKS': '0',
                              'GIT_TERMINAL_PROMPT': '0'})
        require(frozen.returncode == 0 and not frozen.stderr and frozen.stdout == original_manifest,
                'Frozen original workspace dependency project required')
    lock = store.parent / '.package-store-lock/owner.json'
    owner_raw = private_file(lock, 16384)
    owner = json.loads(owner_raw)
    require(owner.get('pid') == os.getppid() and owner.get('jobId') == v['jobId'],
            'Original live shared-store lock required')
    cas = store / 'v11'
    cas_owner_raw = None
    plan_only = False
    if user_cas:
        role = v['userCas']
        require(isinstance(role, dict) and set(role) == {'root', 'ownerSha256', 'mode'}
                and role['root'] == '/Users/admin/Library/pnpm/store'
                and role['mode'] == 'plan'
                and re.fullmatch(r'[a-f0-9]{64}', role['ownerSha256']),
                'Exact original user CAS role required')
        cas_root = Path(role['root']); canonical(cas_root)
        require(cas_root.stat().st_uid == os.getuid() and not cas_root.stat().st_mode & 0o022,
                'Original owned user CAS required')
        cas = cas_root / 'v11'; canonical(cas)
        cas_fd = os.open(cas, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        cas_parent_fd = os.open(cas_root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        def cas_stamp(p, fd):
            s = p.stat(); held = os.fstat(fd)
            require((s.st_dev, s.st_ino) == (held.st_dev, held.st_ino), 'User CAS root occurrence changed')
            return (s.st_dev, s.st_ino, s.st_uid, s.st_mode, s.st_flags, *birth(fd))
        cas_identity = cas_stamp(cas, cas_fd)
        cas_parent_identity = cas_stamp(cas_root, cas_parent_fd)
        require(cas_identity[0] == modules.stat().st_dev and cas_identity[2] == os.getuid()
                and not cas_identity[3] & 0o022 and not cas_identity[4], 'Same-volume original user CAS required')
        cas_owner_file = cas_root / '.aglit-native-sharing-lock/owner.json'
        cas_owner_raw = private_file(cas_owner_file, 16384)
        cas_owner = json.loads(cas_owner_raw)
        require(hashlib.sha256(cas_owner_raw).hexdigest() == role['ownerSha256']
                and set(cas_owner) == {'kind', 'version', 'pid', 'jobId', 'source', 'revision', 'store', 'cas', 'mode', 'nonce', 'startedAt'}
                and cas_owner['kind'] == 'aglit-user-cas-sharing-owner-v1' and cas_owner['version'] == 1
                and all(cas_owner[k] == v[k] for k in ('pid', 'jobId', 'source', 'revision', 'store'))
                and cas_owner['cas'] == str(cas_root) and cas_owner['mode'] == role['mode'],
                'Original live user CAS serialization required')
        plan_only = True
        native_closed(cas)
    metadata = (source / 'node_modules' if workspace_graph else modules) / '.modules.yaml'
    canonical(metadata, False)
    require(metadata.stat().st_size <= 4 * 1024**2, 'Bounded pnpm metadata required')
    metadata_raw = metadata.read_bytes()
    if metadata_raw.lstrip().startswith(b'{'):
        package_metadata = json.loads(metadata_raw)
        storedir, manager = package_metadata.get('storeDir'), package_metadata.get('packageManager')
    else:
        def scalar(key):
            values = re.findall(r'^' + key + r': ([^\r\n]+)$', metadata_raw.decode(), re.MULTILINE)
            require(len(values) == 1, 'Known pnpm metadata field required')
            return values[0]
        storedir, manager = scalar('storeDir'), scalar('packageManager')
    require(storedir == str(cas) and isinstance(manager, str)
            and re.fullmatch(r'pnpm@(11|12)\.\d+\.\d+', manager),
            'Original supported pnpm v11 CAS metadata required')
    canonical(cas / 'files')
    metadata_id = stamp(metadata.stat())
    module_inode, source_inode = modules.stat().st_ino, source.stat().st_ino
    fd = os.open(modules, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        attrs, out = Attrs(5, 0, 0x80000000, 0x80040000, 0, 0, 0), ctypes.create_string_buffer(64)
        require(LIB.fgetattrlist(fd, ctypes.byref(attrs), out, 64, 0) == 0
                and struct.unpack_from('=I5I', out.raw) == (40, 0x80000000, 0x40000, 0, 0, 0),
                'Native persistent volume identity required')
        volume = str(uuid.UUID(bytes=out.raw[24:40]))
    finally:
        os.close(fd)
    head = capture(['/usr/bin/git', '-C', str(source), 'rev-parse', 'HEAD'], 10, 4096)
    require(head.returncode == 0 and not head.stderr and head.stdout.decode().strip() == v['revision'], 'Original frozen source changed')
    identity = {'modules': str(modules), 'inode': str(module_inode), 'volume': volume,
                'metadataSha256': hashlib.sha256(metadata_raw).hexdigest(), 'source': v['revision']}
    if user_cas:
        identity['userCas'] = {'path': str(cas), 'native': list(cas_identity)}
    state = modules / '.aglit-native-sharing'
    canonical(state)
    require(not state.stat().st_mode & 0o077 and len(list(state.iterdir())) <= 16,
            'Private bounded graph custody required')
    require(config_path.parent == state, 'Original graph invocation evidence required')
    pending = state / 'pending.json'
    totals = {'inspected': 0, 'directories': 0, 'sharedFiles': 0, 'privateBytesBeforeSharing': 0,
              'alreadyShared': 0, 'preservedNoCasMatch': 0, 'preservedMetadata': 0,
              'preservedHardlinkOrSpecial': 0, 'detachedHardlinkFiles': 0, 'logicalBytes': 0}

    if user_cas:
        totals.update(wouldShareFiles=0, eligiblePrivateBytes=0, sampledCandidates=0)

    def guard():
        if user_cas:
            require(private_file(cas_owner_file, 16384) == cas_owner_raw
                    and cas_stamp(cas, cas_fd) == cas_identity
                    and cas_stamp(cas_root, cas_parent_fd) == cas_parent_identity,
                    'Original user CAS serialization or native root changed')
        require(not STOP and time.monotonic() < DEADLINE and os.getppid() == v['pid'],
                'Sharing stopped or original owner closed')
        require(private_file(lock, 16384) == owner_raw and private_file(config_path, 16384) == raw
                and modules.stat().st_ino == module_inode and source.stat().st_ino == source_inode
                and stamp(metadata.stat()) == metadata_id, 'Original store/source/metadata custody changed')

    def save(file, value, expected=None):
        previous_raw = private_file(file, 16384) if os.path.lexists(file) else None
        if file == pending:
            require(previous_raw == expected, 'Original interrupted intent changed')
        elif previous_raw is not None:
            previous = json.loads(previous_raw)
            require(isinstance(previous, dict)
                    and set(previous) == {'kind', 'identity', 'at', 'totals', 'complete', 'introducedSharedWritableFiles'}
                    and previous.get('kind') in ('aglit-pnpm-native-sharing-v1', 'aglit-pnpm-native-sharing-v2')
                    and previous.get('identity', {}).get('modules') == str(modules)
                    and previous.get('complete') is True and previous.get('introducedSharedWritableFiles') is False,
                    'Unknown completion evidence protected')
        raw = json.dumps(value, separators=(',', ':')).encode()
        tmp = file.with_name(file.name + '.' + str(uuid.uuid4()) + '.tmp')
        with os.fdopen(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600), 'wb') as f:
            f.write(raw)
            f.flush()
            os.fsync(f.fileno())
        current = private_file(file, 16384) if os.path.lexists(file) else None
        require(current == previous_raw, 'Original sharing evidence changed before publication')
        os.replace(tmp, file)
        fd = os.open(state, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
        return raw

    def clear_pending(expected):
        require(private_file(pending, 16384) == expected, 'Original interrupted intent changed')
        pending.unlink()
        fd = os.open(state, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)

    def named(parent, name):
        try:
            return os.stat(name, dir_fd=parent, follow_symlinks=False)
        except FileNotFoundError:
            return None

    def share(relative, recovery=None, recovery_raw=None):
        path = modules / relative
        require(not Path(relative).is_absolute() and all(x not in ('', '.', '..') for x in relative.split('/')),
                'Confined package payload required')
        canonical(path.parent)
        parent = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        target = donor = staged = None
        try:
            target = os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
            before = os.fstat(target)
            require(before.st_dev == modules.stat().st_dev and before.st_uid == os.getuid(),
                    'Original same-volume payload required')
            if not stat.S_ISREG(before.st_mode) or before.st_nlink < 1 or before.st_flags:
                # Unsupported flags must never hide a shared writable inode.
                require(before.st_nlink == 1, 'Flagged or special shared writable payload protected')
                totals['preservedHardlinkOrSpecial'] += 1
                return
            if not plain(target):
                require(before.st_nlink == 1, 'Metadata-bearing shared writable payload protected')
                totals['preservedMetadata'] += 1
                return
            private_before = private(target) if before.st_nlink == 1 else None
            if private_before == 0 and not recovery:
                totals['alreadyShared'] += 1
                return
            digest = full_hash(target)
            original_birth = birth(target)
            original = stamp(before)
            temp = recovery['temporary'] if recovery else '.aglit-pnpm-share-' + str(uuid.uuid4())
            require(re.fullmatch(r'\.aglit-pnpm-share-[a-f0-9-]{36}', temp), 'Exclusive owned stage required')
            intent_raw = recovery_raw
            intent = recovery

            def qualified_stage(fd, recorded, verify_bytes=False):
                require(isinstance(recorded, dict) and set(recorded) == {'stamp', 'birth'}
                        and isinstance(recorded['stamp'], list) and len(recorded['stamp']) == 9,
                        'Durable exact staged identity required')
                current = os.fstat(fd)
                require(current.st_dev == before.st_dev and stamp(current) == recorded['stamp']
                        and recorded['stamp'][1:5] == recovery_original[1:5]
                        and recorded['stamp'][5] == 1 and recorded['stamp'][6] == recovery_original[6]
                        and recorded['stamp'][8] == 0 and recorded['stamp'][0] != recovery_original[0]
                        and recorded['birth'] == recovery_birth and list(birth(fd)) == recorded['birth']
                        and plain(fd) and private(fd) == 0,
                        'Changed or unsupported staged metadata protected')
                if verify_bytes:
                    require(full_hash(fd) == digest and stamp(os.fstat(fd)) == recorded['stamp'],
                            'Prepared-stage content or identity changed')

            recovery_original = recovery['original'] if recovery else original
            recovery_birth = recovery['birth'] if recovery else list(original_birth)
            if recovery:
                require(recovery['identity'] == identity and recovery['relative'] == relative
                        and recovery['sha512'] == digest, 'Interrupted payload custody changed; preserve intent')
                if recovery['phase'] == 'prepared' and named(parent, temp) is None:
                    # A rename may have completed before its receipt. Settle only
                    # the exact durably recorded new inode, never a same-byte replacement.
                    prepared = recovery['staged']
                    require(isinstance(prepared, dict) and set(prepared) == {'stamp', 'birth'}
                            and isinstance(prepared['stamp'], list) and len(prepared['stamp']) == 9,
                            'Original prepared publication identity required')
                    expected = prepared['stamp']
                    require(expected[0] != recovery_original[0]
                            and expected[1:5] == recovery_original[1:5] and expected[5] == 1
                            and expected[6] == recovery_original[6] and expected[8] == 0
                            and prepared['birth'] == recovery_birth
                            and original[0] == expected[0] and original[:7] == expected[:7]
                            and original[8] == expected[8] == 0 and list(original_birth) == prepared['birth']
                            and private_before == 0 and plain(target),
                            'Interrupted publication changed; original evidence protected')
                    guard()
                    require(stamp(os.fstat(target)) == original
                            and stamp(named(parent, path.name)) == original,
                            'Published target changed during recovery')
                    clear_pending(recovery_raw)
                    return
                require(original == recovery_original and list(original_birth) == recovery_birth,
                        'Interrupted original payload changed')

            donor_before = None
            if recovery and recovery['phase'] in ('cloned', 'prepared'):
                # Reuse the exact qualified stage. Never unlink/reclone an existing
                # stage based on its filename, payload hash or current UID alone.
                staged = os.open(temp, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
                stage_record = recovery['staged']
                qualified_stage(staged, stage_record, verify_bytes=True)
            else:
                require(named(parent, temp) is None,
                        'Unrecorded or interrupted pre-prepare stage protected')
                candidates = [cas / 'files' / digest[:2] / (digest[2:] + suffix)
                              for suffix in ('', '-exec')]
                source_file = next((p for p in candidates if p.exists()), None)
                if source_file is None:
                    require(not recovery and before.st_nlink == 1,
                            'Shared or interrupted CAS donor unavailable; preserve original')
                    totals['preservedNoCasMatch'] += 1
                    return
                canonical(source_file.parent)
                donor = os.open(source_file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
                donor_before = os.fstat(donor)
                require(stat.S_ISREG(donor_before.st_mode) and donor_before.st_uid == os.getuid()
                        and donor_before.st_dev == before.st_dev and donor_before.st_size == before.st_size,
                        'Original native CAS donor required')
                if donor_before.st_flags or not plain(donor):
                    require(not recovery and before.st_nlink == 1, 'Shared or interrupted donor metadata changed')
                    totals['preservedMetadata'] += 1
                    return
                require(full_hash(donor) == digest and stamp(os.fstat(target)) == original,
                        'Full CAS/original content identity failed')
                if plan_only:
                    require(not recovery, 'Plan cannot settle an existing payload intent')
                    totals['wouldShareFiles'] += 1
                    totals['eligiblePrivateBytes'] += private_before or 0
                    return
                intent = {'version': 2, 'identity': identity, 'relative': relative, 'sha512': digest,
                          'original': original, 'temporary': temp, 'birth': list(original_birth),
                          'phase': 'reserved', 'staged': None}
                guard()
                if not recovery:
                    intent_raw = save(pending, intent)
                else:
                    require(private_file(pending, 16384) == intent_raw, 'Original reserved intent changed')
                if LIB.fclonefileat(donor, parent, os.fsencode(temp), 4):  # CLONE_ACL, no copy fallback
                    raise OSError(ctypes.get_errno(), 'Native CAS clone failed; original preserved')
                staged = os.open(temp, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
                created = os.fstat(staged)
                require(stat.S_ISREG(created.st_mode) and created.st_uid == os.getuid()
                        and created.st_nlink == 1 and not created.st_flags and plain(staged)
                        and stamp(named(parent, temp)) == stamp(created),
                        'Unknown or metadata-bearing newly named stage protected')
                os.fchown(staged, before.st_uid, before.st_gid)
                os.fchmod(staged, stat.S_IMODE(before.st_mode))
                os.utime(staged, ns=(before.st_atime_ns, before.st_mtime_ns))
                set_birth(staged, original_birth)
                current = os.fstat(staged)
                require((current.st_mode, current.st_uid, current.st_gid, current.st_mtime_ns) ==
                        (before.st_mode, before.st_uid, before.st_gid, before.st_mtime_ns)
                        and birth(staged) == original_birth and current.st_nlink == 1 and not current.st_flags
                        and plain(staged) and private(staged) == 0,
                        'Native clone content/metadata/private allocation qualification failed')
                os.fsync(staged)
                stage_record = {'stamp': stamp(os.fstat(staged)), 'birth': list(birth(staged))}
                qualified_stage(staged, stage_record)
                # Bind the actual inode and restored metadata before the bounded
                # full read, so cancellation during hashing can resume safely.
                # An existing stage without this binding remains protected.
                intent = {**intent, 'phase': 'cloned', 'staged': stage_record}
                intent_raw = save(pending, intent, expected=intent_raw)
                qualified_stage(staged, stage_record, verify_bytes=True)

            if intent['phase'] == 'cloned':
                intent = {**intent, 'phase': 'prepared'}
                intent_raw = save(pending, intent, expected=intent_raw)
            guard()
            qualified_stage(staged, stage_record)
            require(private_file(pending, 16384) == intent_raw
                    and stamp(os.fstat(target)) == original
                    and stamp(named(parent, path.name)) == original
                    and stamp(named(parent, temp)) == stage_record['stamp']
                    and (donor is None or stamp(os.fstat(donor)) == stamp(donor_before))
                    and (path.parent.stat().st_dev, path.parent.stat().st_ino) ==
                    (os.fstat(parent).st_dev, os.fstat(parent).st_ino),
                    'Original payload, named prepared stage or CAS changed before publication')
            os.replace(temp, path.name, src_dir_fd=parent, dst_dir_fd=parent)
            os.fsync(parent)
            published = named(parent, path.name)
            require(published is not None and str(published.st_ino) == stage_record['stamp'][0]
                    and named(parent, temp) is None and private(staged) == 0,
                    'Native clone publication uncertain; preserve intent')
            clear_pending(intent_raw)
            totals['sharedFiles'] += 1
            totals['privateBytesBeforeSharing'] += private_before or 0
            totals['detachedHardlinkFiles'] += before.st_nlink > 1
        finally:
            for fd in (staged, donor, target, parent):
                if fd is not None:
                    os.close(fd)

    guard()
    native_closed(modules)
    require(not resume_only or os.path.lexists(pending), 'Original pending graph custody required')
    if plan_only:
        require(not os.path.lexists(pending), 'Existing payload intent protected from planning')
    if os.path.lexists(pending):
        old_raw = private_file(pending, 16384)
        old = json.loads(old_raw)
        require(set(old) == {'version', 'identity', 'relative', 'sha512', 'original', 'temporary', 'birth', 'phase', 'staged'}
                and old['version'] == 2 and old['phase'] in ('reserved', 'cloned', 'prepared')
                and (old['staged'] is None if old['phase'] == 'reserved' else isinstance(old['staged'], dict)),
                'Unknown or legacy interrupted sharing intent protected')
        share(old['relative'], old, old_raw)
        require(not pending.exists(), 'Interrupted sharing unresolved; original graph protected')
    if resume_only:
        guard()
        native_closed(modules)
        require(metadata.read_bytes() == metadata_raw, 'Original pnpm graph metadata changed')
        # Settling one exact intent does not attest that the full graph was shared.
        print(json.dumps({'kind': 'aglit-pnpm-native-sharing-resume-v2', 'identity': identity,
                          'at': time.time(), 'totals': totals, 'resolvedPending': True,
                          'complete': False, 'introducedSharedWritableFiles': False}))
        return
    payloads = []
    for parent, dirs, files in os.walk(modules, followlinks=False):
        guard()
        totals['directories'] += 1
        require(totals['directories'] <= 50000, 'Bounded dependency directory count required')
        require(len(Path(parent).relative_to(modules).parts) <= 64, 'Bounded dependency depth required')
        dirs[:] = [name for name in dirs if Path(parent) / name != state
                   and not (Path(parent) / name).is_symlink()]
        for name in files:
            require(not name.startswith('.aglit-pnpm-share-'), 'Unresolved native sharing stage protected')
            path = Path(parent) / name
            s = path.lstat()
            totals['inspected'] += 1
            totals['logicalBytes'] += s.st_size
            require(totals['inspected'] <= 250000 and totals['logicalBytes'] <= 8 * 1024**3,
                    'Bounded original dependency graph required')
            if path == metadata or not stat.S_ISREG(s.st_mode):
                continue
            payloads.append((s.st_size, str(path.relative_to(modules))))
    # A legacy graph can contain hundreds of thousands of tiny files. Reclaim
    # its large private binaries before the bounded pass spends time on them.
    # The same per-file held-hash, native metadata and durable intent guards apply.
    ordered = sorted(payloads, key=lambda row: (-row[0], row[1]))
    for _, relative in (ordered[:64] if plan_only else ordered):
        guard()
        if user_cas:
            totals['sampledCandidates'] += 1
        share(relative)
    guard()
    native_closed(modules)
    require(metadata.read_bytes() == metadata_raw, 'Original pnpm graph metadata changed')
    if user_cas:
        native_closed(cas)
    if plan_only:
        print(json.dumps({'kind': 'aglit-user-cas-sharing-plan-v1', 'identity': identity,
                          'at': time.time(), 'totals': totals, 'complete': False,
                          'sampleLimit': 64, 'payloadCandidates': len(payloads),
                          'payloadChanged': False, 'introducedSharedWritableFiles': False}))
        return
    result = {'kind': 'aglit-pnpm-native-sharing-v2', 'identity': identity, 'at': time.time(),
              'totals': totals, 'complete': True, 'introducedSharedWritableFiles': False}
    save(state / 'last-completed.json', result)
    print(json.dumps(result))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print('Native dependency sharing deferred: ' + str(error)[:400], file=sys.stderr)
        sys.exit(1)
