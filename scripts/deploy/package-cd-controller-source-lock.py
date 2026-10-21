#!/usr/bin/env python3
"""Custody for one original new controller Git lock; no source/tree removal.

renameatx_np is exclusive-name movement, NOT inode CAS. A raced entry is
preserved/restored where possible, never unlinked. Every canonical collector
must retain the controller source through the entire original intent, including
crash recovery. Only the caller-held runner/source guard may authorize a claim.
"""
import ctypes
import errno
import hashlib
import json
import os
from pathlib import Path
import runpy
import select
import stat
import sys
import uuid


def need(value, message):
    if not value:
        raise ValueError(message)


def encode(value):
    return (json.dumps(value, sort_keys=True, separators=(',', ':')) + '\n').encode()


def fsync_directory(fd):
    os.fsync(fd)


def exclusive(directory, name, value):
    fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=directory)
    try:
        raw = value if isinstance(value, bytes) else encode(value)
        at = 0
        while at < len(raw):
            at += os.write(fd, raw[at:])
        os.fsync(fd)
    finally:
        os.close(fd)
    fsync_directory(directory)


def held_json(directory, name, maximum=1048576):
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=directory)
    try:
        s = os.fstat(fd)
        need(stat.S_ISREG(s.st_mode) and s.st_uid == os.getuid() and s.st_nlink == 1
             and not s.st_mode & 0o077 and 0 < s.st_size <= maximum, 'Private original lock intent required')
        raw = os.pread(fd, maximum + 1, 0)
        need(len(raw) == s.st_size and same_stat(s, os.fstat(fd))
             and same_stat(s, os.stat(name, dir_fd=directory, follow_symlinks=False)), 'Lock intent changed reading')
        return json.loads(raw), hashlib.sha256(raw).hexdigest()
    finally:
        os.close(fd)


def same_stat(a, b):
    return (a.st_dev, a.st_ino, a.st_mode, a.st_uid, a.st_gid, a.st_nlink, a.st_size,
            a.st_mtime_ns, a.st_ctime_ns) == (b.st_dev, b.st_ino, b.st_mode, b.st_uid,
                                            b.st_gid, b.st_nlink, b.st_size, b.st_mtime_ns, b.st_ctime_ns)


def directory(path, private=False):
    need(path.is_absolute() and path.resolve() == path, 'Canonical lock custody route required')
    s = path.lstat()
    need(stat.S_ISDIR(s.st_mode) and s.st_uid == os.getuid()
         and not s.st_mode & (0o077 if private else 0o022), 'Original lock custody directory required')
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        need(s.st_dev == os.fstat(fd).st_dev and s.st_ino == os.fstat(fd).st_ino, 'Lock custody directory changed')
        return fd
    except BaseException:
        os.close(fd)
        raise


def observe(fd, native):
    s = os.fstat(fd)
    need(stat.S_ISREG(s.st_mode) and s.st_uid == os.getuid() and s.st_nlink == 1
         and not s.st_mode & 0o022 and not s.st_flags and 0 < s.st_size <= 4096, 'Original bounded Git lock required')
    raw = os.pread(fd, s.st_size + 1, 0)
    need(len(raw) == s.st_size and same_stat(s, os.fstat(fd)), 'Held Git lock changed')
    return {'volume': native['volume'](fd), 'identity': [str(v) for v in native['stamp'](s)],
            'birth': native['birth'](fd), 'metadata': native['metadata'](fd),
            'sha256': hashlib.sha256(raw).hexdigest()}, raw


def original_equal(actual, expected, renamed=False):
    expected = {k: v for k, v in expected.items() if k != 'path'}
    if renamed:
        # Rename changes only ctime, checked against the one original held FD.
        actual = {**actual, 'identity': list(actual['identity'])}
        expected = {**expected, 'identity': list(expected['identity'])}
        actual['identity'][7] = expected['identity'][7]
    return actual == expected


def rename_exclusive(from_fd, before, to_fd, after):
    libc = ctypes.CDLL(None, use_errno=True)
    rename = libc.renameatx_np
    rename.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    rename.restype = ctypes.c_int
    if rename(from_fd, os.fsencode(before), to_fd, os.fsencode(after), 4) != 0:  # Darwin RENAME_EXCL
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error))


def absent(fd, name):
    try:
        os.stat(name, dir_fd=fd, follow_symlinks=False)
        return False
    except FileNotFoundError:
        return True


def journal(directory_fd, event):
    # Per-phase exclusive records avoid a rewritten mutable terminal assertion.
    exclusive(directory_fd, event['phase'] + '.json', event)


def claim_original_lock(row, capsule, native, guard, hook=None):
    """Called only while original runner lease + source guard remain held.

    guard() must freshly validate original source/parent/queue/selector ownership.
    Core qualification can inject a race hook; production CLI cannot request it.
    """
    need(sys.platform == 'darwin' and callable(guard), 'Native original source guard required')
    registration = Path(row['registration']);capsule = Path(capsule)
    reg_fd = directory(registration);audit_fd = None
    fd = None
    try:
        audit_fd = directory(capsule, True)
        need(native['volume'](reg_fd) == native['volume'](audit_fd), 'Lock custody requires one native volume')
        guard()
        # Every interrupted original intent is reconciled; never create a new
        # claim around an existing/different custody file.
        if not absent(audit_fd, 'intent.json'):
            intent, digest = held_json(audit_fd, 'intent.json')
            need(intent['kind'] == 'aglit-controller-original-lock-intent-v1'
                 and intent['sourceRoot'] == row['sourceRoot'] and intent['registration'] == str(registration)
                 and intent['admissionSha256'] == row['admissionSha256']
                 and intent['closingSha256'] == row['closingSha256']
                 and intent['original'] == row['original'], 'Different original source lock intent protected')
            need(absent(audit_fd, 'replacement-preserved.json'), 'Raced replacement custody requires explicit recovery')
            need(not absent(audit_fd, 'original.lock'), 'Interrupted unknown claim protected')
            fd = os.open('original.lock', os.O_RDONLY | os.O_NOFOLLOW, dir_fd=audit_fd)
            actual, _ = observe(fd, native)
            need(original_equal(actual, row['original'], True), 'Original claimed lock changed')
            if absent(audit_fd,'claimed.json'):
                need(absent(reg_fd,'locked'),'Replacement after interrupted claim protected')
                guard()
                journal(audit_fd,{'phase':'claimed','intentSha256':digest,'originalMatched':True,'reconciledOriginalIntent':True,'sourceRoot':row['sourceRoot'],'sourceRemovalAuthorized':False})
            claimed, _ = held_json(audit_fd, 'claimed.json')
            need(claimed['intentSha256'] == digest and claimed['originalMatched'] is True, 'Original claim receipt differs')
            need(absent(reg_fd, 'locked'), 'Another owner relocked the source')
            guard()
            return {'state': 'claimed', 'resumedOriginalIntent': True, 'intentSha256': digest,
                    'sourceRoot': row['sourceRoot'], 'sourceRemovalAuthorized': False}
        need(absent(audit_fd, 'original.lock'), 'Unknown claim file protected')
        fd = os.open('locked', os.O_RDONLY | os.O_NOFOLLOW, dir_fd=reg_fd)
        original, raw = observe(fd, native)
        need(original_equal(original, row['original']), 'Original Git lock changed before intent')
        intent = {'kind': 'aglit-controller-original-lock-intent-v1', 'version': 1,
                  'sourceRoot': row['sourceRoot'], 'registration': str(registration),
                  'admissionSha256': row['admissionSha256'], 'closingSha256': row['closingSha256'],
                  'original': row['original'], 'guardBinding': row['guardBinding']}
        exclusive(audit_fd, 'original-lock-bytes', raw)
        exclusive(audit_fd, 'intent.json', intent)
        intent_sha = hashlib.sha256(encode(intent)).hexdigest()
        guard()
        need(same_stat(os.fstat(fd), os.stat('locked', dir_fd=reg_fd, follow_symlinks=False)), 'Original named Git lock replaced')
        if hook:
            hook('after-final-named-check')
        # This is NOT CAS. Freshly inspect the claimed inode; every unexpected
        # entry is preserved, with no source removal and no generic unlink.
        rename_exclusive(reg_fd, 'locked', audit_fd, 'original.lock')
        fsync_directory(reg_fd);fsync_directory(audit_fd)
        if hook:
            hook('after-claim')
        claim_stat = os.stat('original.lock', dir_fd=audit_fd, follow_symlinks=False)
        held = os.fstat(fd)
        matched = claim_stat.st_dev == held.st_dev and claim_stat.st_ino == held.st_ino
        if not matched:
            restored = False
            try:
                rename_exclusive(audit_fd, 'original.lock', reg_fd, 'locked')
                fsync_directory(reg_fd);fsync_directory(audit_fd)
                restored = True
            except OSError as error:
                need(error.errno == errno.EEXIST, 'Unknown replacement restore outcome protected')
            journal(audit_fd, {'phase': 'replacement-preserved', 'intentSha256': intent_sha,
                              'restoredWithoutReplacement': restored, 'sourceRemovalAuthorized': False})
            raise ValueError('Raced replacement preserved; original source remains protected')
        actual, _ = observe(fd, native)
        need(original_equal(actual, original, True), 'Original held lock changed during claim')
        journal(audit_fd, {'phase': 'claimed', 'intentSha256': intent_sha, 'originalMatched': True,
                          'sourceRoot': row['sourceRoot'], 'sourceRemovalAuthorized': False})
        need(absent(reg_fd, 'locked'), 'Another owner relocked while original was claimed')
        guard()
        return {'state': 'claimed', 'resumedOriginalIntent': False, 'intentSha256': intent_sha,
                'sourceRoot': row['sourceRoot'], 'sourceRemovalAuthorized': False}
    finally:
        if fd is not None:
            os.close(fd)
        if audit_fd is not None:
            os.close(audit_fd)
        os.close(reg_fd)
