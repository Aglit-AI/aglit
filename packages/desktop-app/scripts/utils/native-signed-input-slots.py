#!/usr/bin/env python3
"""Five fixed runtime inputs: original unsealed producer -> signed native slots."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import runpy
import stat
import subprocess
import sys
import time
import uuid

CORE = runpy.run_path(str(Path(__file__).with_name('native-packaged-input-sharing.py')), run_name='signed_slot_native_primitives')
need, observed, stamp, full_hash = [CORE[k] for k in ['need', 'observed', 'stamp', 'full_hash']]
canonical_directory, clone_from_fd, rename_exclusive = [CORE[k] for k in ['canonical_directory', 'clone_from_fd', 'rename_exclusive']]


def encoded(value):
    return (json.dumps(value, sort_keys=True, separators=(',', ':')) + '\n').encode()


def private_directory(path, create=False):
    if create and not os.path.lexists(path):
        os.mkdir(path, 0o700)
    s = canonical_directory(path)
    need(stat.S_IMODE(s.st_mode) == 0o700 and not s.st_flags, 'Private signed-slot directory required')
    return s


def held_record(path, maximum=65536):
    need(path.resolve() == path, 'Canonical signed-slot record required')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        s = os.fstat(fd)
        need(stat.S_ISREG(s.st_mode) and s.st_uid == os.getuid() and s.st_nlink == 1
             and not s.st_mode & 0o077 and 0 < s.st_size <= maximum, 'Private signed-slot record required')
        raw = os.read(fd, maximum + 1)
        need(len(raw) == s.st_size and stamp(s) == stamp(os.fstat(fd)) == stamp(path.lstat()), 'Signed-slot record changed')
        return json.loads(raw), raw, observed(fd)
    finally:
        os.close(fd)


def exclusive_record(path, value):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        raw = encoded(value)
        need(os.write(fd, raw) == len(raw), 'Incomplete signed-slot record')
        os.fsync(fd)
    finally:
        os.close(fd)
    parent = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(parent)
    finally:
        os.close(parent)


def command(args):
    p = subprocess.run(args, capture_output=True, timeout=120)
    need(len(p.stdout) + len(p.stderr) <= 1024 * 1024, 'Signed-input native output bound')
    if p.returncode != 0:
        text = (p.stdout + p.stderr).decode(errors='replace').lower()
        reasons = [('keychain-item-missing', 'specified item could not be found'), ('keychain-locked', 'interaction is not allowed'),
                   ('keychain-internal', 'errsecinternalcomponent'), ('timestamp-unavailable', 'timestamp service'),
                   ('signature-invalid', 'invalid signature'), ('code-object-format', 'code object is not signed'),
                   ('operation-denied', 'operation not permitted')]
        reason = next((name for name, pattern in reasons if pattern in text), 'unknown')
        raise ValueError('Signed-input native command refused:' + reason)
    return p.stdout + p.stderr


def contract(value):
    keys = {'version', 'identity', 'team', 'entitlements', 'entitlementsSha512', 'hardenedRuntime',
            'timestamp', 'requirements', 'additionalArguments', 'keychain'}
    need(set(value) == keys and value['version'] == 1 and re.fullmatch(r'[a-fA-F0-9]{40}', value['identity'])
         and value['team'] == '8DVJD3J343' and value['hardenedRuntime'] is True
         and value['timestamp'] == 'default' and value['requirements'] is None
         and value['additionalArguments'] == [] and re.fullmatch(r'[a-f0-9]{128}', value['entitlementsSha512']),
         'Exact supported per-file signing contract required')
    path = Path(value['entitlements'])
    need(path.is_absolute() and path.resolve() == path, 'Canonical signing entitlements required')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        s = os.fstat(fd)
        need(stat.S_ISREG(s.st_mode) and s.st_uid == os.getuid() and not s.st_mode & 0o022
             and 0 < s.st_size <= 65536, 'Owned bounded signing entitlements required')
        raw = os.read(fd, 65537)
        need(len(raw) == s.st_size and hashlib.sha512(raw).hexdigest() == value['entitlementsSha512']
             and stamp(s) == stamp(path.lstat()) == stamp(os.fstat(fd)), 'Signing entitlements changed')
        parsed = plistlib.loads(raw)
        need(isinstance(parsed, dict), 'Typed signing entitlements required')
    finally:
        os.close(fd)
    keychain = value['keychain']
    need(keychain is None or isinstance(keychain, str) and Path(keychain).is_absolute()
         and not any(ord(c) < 32 for c in keychain), 'Exact native signing keychain path required')
    semantic = {k: v for k, v in value.items() if k not in {'entitlements', 'keychain'}}
    return semantic, parsed


def verify_signature(path, value, expected_entitlements):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        before = observed(fd)
        st = os.fstat(fd)
        need(path.resolve() == path and stat.S_ISREG(st.st_mode) and st.st_uid == os.getuid()
             and st.st_nlink == 1 and not st.st_flags, 'Original single-link signed-slot file required')
        command(['/usr/bin/codesign', '--verify', '--strict', '-R', '=certificate leaf = H"' + value['identity'] + '"', str(path)])
        text = command(['/usr/bin/codesign', '--display', '--verbose=4', str(path)]).decode()
        need(re.search(r'^TeamIdentifier=' + re.escape(value['team']) + r'$', text, re.M)
             and re.search(r'\bflags=0x10000\(runtime\)(?:\s|$)', text)
             and re.search(r'^Timestamp=.+$', text, re.M), 'Signed-input identity/runtime/timestamp differs')
        raw = command(['/usr/bin/codesign', '--display', '--entitlements', ':-', str(path)])
        start, end = raw.find(b'<?xml'), raw.find(b'</plist>')
        need(start >= 0 and end >= start and plistlib.loads(raw[start:end + 8]) == expected_entitlements,
             'Signed-input entitlements differ')
        need(observed(fd) == before and stamp(path.lstat()) == stamp(os.fstat(fd)), 'Signed-input verification changed')
    finally:
        os.close(fd)


def native_closed(path, identities):
    p = subprocess.run(['/bin/ps', '-axo', 'pid=,command='], capture_output=True, timeout=10)
    need(p.returncode == 0 and not p.stderr and len(p.stdout) < 8 * 1024 ** 2, 'Native slot process inventory incomplete')
    for line in p.stdout.decode().splitlines():
        pid, _, command_text = line.strip().partition(' ')
        need(int(pid) == os.getpid() or str(path) not in command_text, 'Signed slot has a native process')
    p = subprocess.run(['/usr/sbin/lsof', '-nP', '-Fpin'], capture_output=True, timeout=45)
    need(p.returncode == 0 and not p.stderr and len(p.stdout) < 64 * 1024 ** 2, 'Native slot reference inventory incomplete')
    pid = None
    for line in p.stdout.decode().splitlines():
        if line.startswith('p'):
            pid = int(line[1:])
        elif pid != os.getpid() and line.startswith('i') and line[1:].isdigit():
            need(int(line[1:]) not in identities, 'Signed slot inode has a native holder')
        elif pid != os.getpid() and line.startswith('n'):
            name = line[1:]
            need(name != str(path) and not name.startswith(str(path) + '/'), 'Signed slot has an open/cwd/mapped reference')


def close_current(snapshot):
    if snapshot is not None:
        for _, fd, _, _ in snapshot['files']:
            os.close(fd)
        os.close(snapshot['fd'])


def check_current(current, snapshot):
    directory = snapshot['fd']
    need(observed(directory) == snapshot['directory']
         and stamp(current.lstat()) == stamp(os.fstat(directory))
         and set(os.listdir(directory)) == {name for name, _, _, _ in snapshot['files']},
         'Original signed-slot directory changed')
    for name, fd, original, digest in snapshot['files']:
        need(observed(fd) == original
             and stamp(os.stat(name, dir_fd=directory, follow_symlinks=False)) == stamp(os.fstat(fd))
             and full_hash(fd, time.monotonic() + 120) == digest
             and observed(fd) == original, 'Original admitted signed-slot file changed')


def capture_current(current, file_name, role, arch):
    private_directory(current)
    directory = os.open(current, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    snapshot = {'fd': directory, 'directory': observed(directory), 'files': []}
    try:
        need(snapshot['directory']['metadata']['aclSha512'] is None
             and set(os.listdir(directory)) == {file_name, 'metadata.json'}, 'Unknown signed-slot entries preserved')
        for name in sorted([file_name, 'metadata.json']):
            fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
            try:
                s = os.fstat(fd)
                need(stat.S_ISREG(s.st_mode) and s.st_uid == os.getuid() and s.st_nlink == 1
                     and not s.st_mode & 0o022 and not s.st_flags and 0 < s.st_size <= 2 * 1024 ** 3,
                     'Unknown signed-slot file preserved')
                original = observed(fd)
                digest = full_hash(fd, time.monotonic() + 120)
                need(observed(fd) == original, 'Signed-slot file changed during admission')
                snapshot['files'].append((name, fd, original, digest))
                fd = None
            finally:
                if fd is not None:
                    os.close(fd)
        metadata_row = next(row for row in snapshot['files'] if row[0] == 'metadata.json')
        need(not os.fstat(metadata_row[1]).st_mode & 0o077 and os.fstat(metadata_row[1]).st_size <= 65536,
             'Private bounded signed-slot metadata required')
        os.lseek(metadata_row[1], 0, os.SEEK_SET)
        raw = os.read(metadata_row[1], 65537)
        value = json.loads(raw)
        need(set(value) == {'kind', 'version', 'key', 'role', 'arch', 'inputSha512', 'signedSha512', 'fileName', 'bytes'}
             and raw == encoded(value) and value['kind'] == 'aglit-native-signed-input-slot-v1'
             and type(value['version']) is int and value['version'] == 1 and value['role'] == role
             and value['arch'] == arch and value['fileName'] == file_name
             and all(isinstance(value[key], str) and re.fullmatch(r'[a-f0-9]{128}', value[key])
                     for key in ['key', 'inputSha512', 'signedSha512'])
             and type(value['bytes']) is int and 0 < value['bytes'] <= 2 * 1024 ** 3,
             'Exact signed-slot metadata binding required')
        payload = next(row for row in snapshot['files'] if row[0] == file_name)
        need(os.fstat(payload[1]).st_size == value['bytes'] and payload[3] == value['signedSha512'],
             'Original signed-slot payload differs from manifest')
        check_current(current, snapshot)
        snapshot['metadata'] = value
        return snapshot
    except BaseException:
        close_current(snapshot)
        raise


def retire_current(current, stage, snapshot):
    check_current(current, snapshot)
    parent = os.open(current.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    directory = os.dup(snapshot['fd'])
    held = []
    try:
        before = snapshot['directory']
        for name, fd, original, digest in snapshot['files']:
            held.append((name, os.dup(fd), original, digest))
        inodes = {os.fstat(directory).st_ino, *(os.fstat(fd).st_ino for _, fd, _, _ in held)}
        native_closed(current, inodes)
        exclusive_record(stage / 'retire-intent.json', {'kind': 'aglit-signed-slot-retire-v1', 'path': str(current),
                         'directory': before, 'files': [{'name': n, 'identity': o, 'sha512': h} for n, _, o, h in held]})
        need(observed(directory) == before and stamp(current.lstat()) == stamp(os.fstat(directory)), 'Signed-slot directory changed')
        for name, fd, original, digest in held:
            need(observed(fd) == original and stamp(os.stat(name, dir_fd=directory, follow_symlinks=False)) == stamp(os.fstat(fd))
                 and full_hash(fd, time.monotonic() + 120) == digest, 'Signed-slot file changed')
        stage_fd = os.open(stage, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            rename_exclusive(parent, 'current', stage_fd, 'previous')
            os.fsync(parent); os.fsync(stage_fd)
            native_closed(stage / 'previous', inodes)
            for name, fd, original, digest in held:
                need(observed(fd) == original and stamp(os.stat(name, dir_fd=directory, follow_symlinks=False)) == stamp(os.fstat(fd))
                     and full_hash(fd, time.monotonic() + 120) == digest, 'Claimed signed-slot file changed')
                os.unlink(name, dir_fd=directory)
                need(os.fstat(fd).st_nlink == 0, 'Old signed slot remains linked')
                os.fsync(directory)
            need(not os.listdir(directory), 'Unknown old signed-slot entry preserved')
            os.rmdir('previous', dir_fd=stage_fd); os.fsync(stage_fd)
        finally:
            os.close(stage_fd)
    finally:
        for _, fd, _, _ in held:
            os.close(fd)
        os.close(directory); os.close(parent)


def prepare(package_root, app, request):
    guard = CORE['original_stage_guard'](package_root, app)
    need(set(request) == {'version', 'arch', 'signerSha512', 'requests'} and request['version'] == 1
         and request['arch'] in {'arm64', 'x64'} and re.fullmatch('[a-f0-9]{128}', request['signerSha512'])
         and isinstance(request['requests'], list) and 0 < len(request['requests']) <= 10, 'Exact bounded signed-slot request required')
    arch = request['arch']
    need(app.parent.name in ({'mac-arm64'} if arch == 'arm64' else {'mac-x64', 'mac'}), 'Original App architecture required')
    triple = 'aarch64' if arch == 'arm64' else 'x86_64'
    relatives = {'runtime-node': 'dist-electron/runtime/node',
        'claude': 'node_modules/@anthropic-ai/claude-code-darwin-' + arch + '/claude',
        'codex': 'node_modules/@openai/codex-darwin-' + arch + '/vendor/' + triple + '-apple-darwin/bin/codex',
        'codex-host': 'node_modules/@openai/codex-darwin-' + arch + '/vendor/' + triple + '-apple-darwin/bin/codex-code-mode-host',
        'ffmpeg': 'node_modules/@ffmpeg-installer/darwin-' + arch + '/ffmpeg'}
    reference = json.loads(os.environ['AGLIT_PACKAGE_BUILD_RESERVATION'])
    capsule = Path(reference['evidence']).parent
    operation, operation_raw, _ = held_record(Path(reference['evidence']), 1024 ** 2)
    allocation, allocation_raw, _ = held_record(capsule / 'allocation.json', 1024 ** 2)
    need(hashlib.sha256(operation_raw).hexdigest() == reference['sha256']
         and hashlib.sha256(allocation_raw).hexdigest() == operation['allocationSha256'], 'Original signed-slot allocation changed')
    artifact_root = Path(allocation['artifactRoot']); canonical_directory(artifact_root)
    root_fd = os.open(artifact_root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    root_stat = os.fstat(root_fd); root_birth = CORE['birth'](root_fd)
    need([str(root_stat.st_ino), str(root_stat.st_mode), str(root_stat.st_uid), str(root_stat.st_gid),
          str(root_birth[0] * 1000000000 + root_birth[1])] == allocation['artifactRootIdentity'], 'Original artifact root changed')
    original_guard = guard
    held_directories = [(artifact_root, root_fd)]
    def invariant(st):
        return [st.st_dev, st.st_ino, st.st_mode, st.st_uid, st.st_gid, st.st_flags]
    def guard():
        original_guard()
        for path, fd in held_directories:
            need(path.resolve() == path and invariant(path.lstat()) == invariant(os.fstat(fd))
                 and CORE['metadata'](fd)['aclSha512'] is None, 'Signed-slot parent custody changed')
    def hold_directory(path):
        fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        held_directories.append((path, fd)); guard()
        return fd
    pool = artifact_root / 'native-signed-inputs'; private_directory(pool, True); hold_directory(pool)
    arch_root = pool / arch; private_directory(arch_root, True); hold_directory(arch_root)
    need(set(os.listdir(arch_root)).issubset(set(relatives) | {'.lock'}), 'Unknown signed-slot role preserved')
    lock_path = arch_root / '.lock'
    lock_fd = os.open(lock_path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    rows = []
    try:
        s = os.fstat(lock_fd)
        need(stat.S_ISREG(s.st_mode) and s.st_uid == os.getuid() and s.st_nlink == 1
             and not s.st_mode & 0o077 and stamp(s) == stamp(lock_path.lstat()), 'Original signed-slot lock required')
        try:
            fcntl.flock(lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return {'kind': 'aglit-native-signed-input-slots-v1', 'prepared': [], 'deferred': 'slot-owner-active'}
        seen, total = set(), 0
        for row in request['requests']:
            guard()
            need(set(row) == {'role', 'layout', 'relative', 'contract'} and row['role'] in relatives
                 and row['relative'] == relatives[row['role']] and row['layout'] in {'app', 'app.asar.unpacked'}
                 and (row['role'], row['layout']) not in seen, 'Fixed signed-slot role required')
            seen.add((row['role'], row['layout']))
            target = app / 'Contents/Resources' / row['layout'] / row['relative']
            need(target.resolve() == target, 'Original signed-input target required')
            source = os.open(target, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            current_snapshot = None
            try:
                original = observed(source); st = os.fstat(source)
                need(stat.S_ISREG(st.st_mode) and st.st_uid == os.getuid() and st.st_nlink == 1
                     and 0 < st.st_size <= 2 * 1024 ** 3, 'Owned original signing input required')
                total += st.st_size; need(total <= 8 * 1024 ** 3, 'Signed-input byte bound')
                need(os.read(source, 4) in {b'\xcf\xfa\xed\xfe', b'\xfe\xed\xfa\xcf', b'\xca\xfe\xba\xbe', b'\xbe\xba\xfe\xca', b'\xca\xfe\xba\xbf'}, 'Mach-O signed input required')
                input_hash = full_hash(source, time.monotonic() + 120)
                policy, parsed_entitlements = contract(row['contract'])
                key = hashlib.sha512(encoded({'role': row['role'], 'arch': arch, 'inputSha512': input_hash,
                                     'contract': policy, 'signerSha512': request['signerSha512']})).hexdigest()
                role_root = arch_root / row['role']; private_directory(role_root, True); hold_directory(role_root)
                if set(os.listdir(role_root)) - {'current'}:
                    continue  # One original interrupted stage is protected; no new allocation.
                current = role_root / 'current'; existing = None
                guard()
                if os.path.lexists(current):
                    try:
                        current_snapshot = capture_current(current, target.name, row['role'], arch)
                        existing = current_snapshot['metadata']
                        verify_signature(current / target.name, row['contract'], parsed_entitlements)
                        check_current(current, current_snapshot)
                    except (OSError, ValueError, KeyError, TypeError, subprocess.TimeoutExpired):
                        continue  # Unknown/corrupt slots remain protected; normal App signing continues.
                cache_hit = existing is not None and existing['key'] == key
                if not cache_hit:
                    if existing is not None:
                        ids = {os.fstat(current_snapshot['fd']).st_ino, *(os.fstat(fd).st_ino for _, fd, _, _ in current_snapshot['files'])}
                        try:
                            native_closed(current, ids)
                        except (OSError, ValueError, subprocess.TimeoutExpired):
                            continue  # Preserve a used/unknown old slot; the App uses its normal signer.
                    guard()
                    stage = role_root / ('.pending-' + str(uuid.uuid4())); os.mkdir(stage, 0o700)
                    stage_fd = os.open(stage, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
                    try:
                        clone_from_fd(source, stage_fd, target.name)
                        need(observed(source) == original and stamp(target.lstat()) == stamp(os.fstat(source)), 'Original signing input changed')
                        staged = stage / target.name
                        args = ['/usr/bin/codesign', '--sign', row['contract']['identity'], '--force']
                        if row['contract']['keychain']:
                            args += ['--keychain', row['contract']['keychain']]
                        args += ['--timestamp', '--options', 'runtime', '--entitlements', row['contract']['entitlements'], str(staged)]
                        guard(); contract(row['contract']); command(args); contract(row['contract']); guard()
                        verify_signature(staged, row['contract'], parsed_entitlements)
                        signed_fd = os.open(staged, os.O_RDONLY | os.O_NOFOLLOW)
                        try:
                            signed_hash = full_hash(signed_fd, time.monotonic() + 120); signed_size = os.fstat(signed_fd).st_size
                            os.fsync(signed_fd)
                        finally:
                            os.close(signed_fd)
                        metadata = {'kind': 'aglit-native-signed-input-slot-v1', 'version': 1, 'key': key,
                                    'role': row['role'], 'arch': arch, 'inputSha512': input_hash,
                                    'signedSha512': signed_hash, 'fileName': target.name, 'bytes': signed_size}
                        exclusive_record(stage / 'metadata.json', metadata)
                        guard()
                        if existing is not None:
                            retire_current(current, stage, current_snapshot)
                            # Its immutable retirement digest is preserved in this original build capsule.
                            retirement, raw, _ = held_record(stage / 'retire-intent.json')
                            audit_root = Path(allocation['outputs']['workspace'])
                            need(audit_root == capsule / 'build-logs', 'Original signing audit workspace required')
                            private_directory(audit_root, True)
                            exclusive_record(audit_root / ('signed-slot-retirement-' + str(uuid.uuid4()) + '.json'), retirement)
                            os.unlink(stage / 'retire-intent.json'); os.fsync(stage_fd)
                        role_fd = os.open(role_root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
                        try:
                            rename_exclusive(role_fd, stage.name, role_fd, 'current'); os.fsync(role_fd)
                        finally:
                            os.close(role_fd)
                        existing = metadata
                    finally:
                        os.close(stage_fd)
                signed = current / target.name
                signed_fd = os.open(signed, os.O_RDONLY | os.O_NOFOLLOW)
                try:
                    need(full_hash(signed_fd, time.monotonic() + 120) == existing['signedSha512']
                         and os.fstat(signed_fd).st_size == existing['bytes'], 'Signed slot bytes changed')
                finally:
                    os.close(signed_fd)
                verify_signature(signed, row['contract'], parsed_entitlements)
                if cache_hit:
                    check_current(current, current_snapshot)
                need(observed(source) == original and stamp(target.lstat()) == stamp(os.fstat(source)), 'Original App signing input changed')
                guard()
                shared = CORE['share_pair'](signed, target, time.monotonic() + 120, input_hash, existing['signedSha512'])
                guard(); verify_signature(target, row['contract'], parsed_entitlements)
                if cache_hit:
                    check_current(current, current_snapshot)
                rows.append({'role': row['role'], 'layout': row['layout'], 'path': str(target), 'sha512': existing['signedSha512'],
                             'cacheHit': cache_hit, 'privateAfterBytes': shared['privateAfterBytes']})
            finally:
                close_current(current_snapshot)
                os.close(source)
        return {'kind': 'aglit-native-signed-input-slots-v1', 'prepared': rows, 'initialSignedDonorPopulationIsNotReclaimedBytes': True}
    finally:
        os.close(lock_fd)
        for _, fd in reversed(held_directories):
            os.close(fd)


if __name__ == '__main__':
    try:
        need(sys.platform == 'darwin' and len(sys.argv) == 3, 'Original Darwin signing producer required')
        raw = sys.stdin.buffer.readline(65537)
        need(raw.endswith(b'\n') and len(raw) <= 65536 and sys.stdin.buffer.read(1) == b'', 'One bounded signed-slot request required')
        print(json.dumps(prepare(Path(sys.argv[1]), Path(sys.argv[2]), json.loads(raw))))
    except (OSError, ValueError, KeyError, RuntimeError, subprocess.TimeoutExpired, plistlib.InvalidFileException) as error:
        print(json.dumps({'kind': 'aglit-native-signed-input-slots-attention-v1', 'refusalSha256': hashlib.sha256(str(error).encode()).hexdigest()}))
        sys.exit(1)
