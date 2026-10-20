#!/usr/bin/env python3
"""Clone one fresh publication asset; Darwin must not fall back to copying."""
import ctypes
import json
import os
from pathlib import Path
import re
import stat
import sys


def clone_asset(source, destination):
    if (sys.platform != 'darwin' or not source.is_absolute()
            or not destination.is_absolute() or source.resolve() != source
            or destination.parent.resolve() != destination.parent
            or source.name != destination.name
            or not re.fullmatch(r'Aglit\.(?:AI|Customer)-\d+\.\d+\.\d+-mac-arm64\.(?:dmg|zip|zip\.blockmap)', source.name)
            or os.path.lexists(destination)):
        raise ValueError('Exact canonical publication asset required')
    original = source.lstat()
    parent = destination.parent.lstat()
    if (not stat.S_ISREG(original.st_mode) or original.st_uid != os.getuid()
            or original.st_nlink != 1 or original.st_mode & 0o022
            or not 0 < original.st_size <= 2 * 1024 ** 3
            or not stat.S_ISDIR(parent.st_mode) or parent.st_uid != os.getuid()
            or parent.st_mode & 0o077 or original.st_dev != parent.st_dev):
        raise ValueError('Owned same-volume publication asset required')

    def stamp(value):
        return (value.st_dev, value.st_ino, value.st_mode, value.st_uid,
                value.st_gid, value.st_nlink, value.st_size, value.st_mtime_ns,
                value.st_ctime_ns, value.st_flags)

    native = ctypes.CDLL('/usr/lib/libSystem.B.dylib', use_errno=True).copyfile
    native.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_void_p, ctypes.c_uint32]
    native.restype = ctypes.c_int
    # COPYFILE_CLONE_FORCE | ACL | NOFOLLOW_SRC | NOFOLLOW_DST, no copy fallback.
    if native(os.fsencode(source), os.fsencode(destination), None,
              (1 << 25) | (1 << 0) | (1 << 18) | (1 << 19)):
        raise OSError(ctypes.get_errno(), 'Native publication clone unavailable')
    made = destination.lstat()
    if (made.st_uid, made.st_gid) != (original.st_uid, original.st_gid):
        os.chown(destination, original.st_uid, original.st_gid, follow_symlinks=False)
        made = destination.lstat()
    if (stamp(source.lstat()) != stamp(original) or not stat.S_ISREG(made.st_mode)
            or made.st_ino == original.st_ino or made.st_nlink != 1
            or (made.st_dev, made.st_size, made.st_mode, made.st_uid, made.st_gid,
                made.st_mtime_ns, made.st_flags) !=
               (original.st_dev, original.st_size, original.st_mode, original.st_uid,
                original.st_gid, original.st_mtime_ns, original.st_flags)):
        raise ValueError('Publication source or native clone changed')
    with destination.open('rb') as output:
        os.fsync(output.fileno())
    return {'kind': 'aglit-publication-native-clone-v1', 'cloned': True,
            'fullCopyFallback': False, 'logicalBytes': made.st_size}


if __name__ == '__main__':
    try:
        if len(sys.argv) != 3:
            raise ValueError('Exact source and destination required')
        print(json.dumps(clone_asset(Path(sys.argv[1]), Path(sys.argv[2]))))
    except (OSError, ValueError):
        print(json.dumps({'error': 'native-publication-clone-unavailable'}))
        sys.exit(1)
