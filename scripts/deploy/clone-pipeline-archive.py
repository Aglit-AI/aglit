#!/usr/bin/env python3
"""Clone one newly sealed installer archive through Darwin's native API."""
import ctypes
import json
import os
from pathlib import Path
import stat
import sys


def clone_archive(source, destination):
    if (sys.platform != 'darwin' or not source.is_absolute()
            or not destination.is_absolute() or source.resolve() != source
            or destination.parent.resolve() != destination.parent
            or source.suffix.lower() != '.zip' or destination.name != 'release.zip'
            or os.path.lexists(destination)):
        raise ValueError('Separate canonical installer archive paths required')
    original = source.lstat()
    parent = destination.parent.lstat()
    if (not stat.S_ISREG(original.st_mode) or original.st_uid != os.getuid()
            or not 0 < original.st_size <= 8 * 1024 ** 3
            or not stat.S_ISDIR(parent.st_mode) or parent.st_uid != os.getuid()
            or parent.st_mode & 0o077 or original.st_dev != parent.st_dev):
        raise ValueError('Owned archive and private same-volume output required')

    def stamp(value):
        return (value.st_dev, value.st_ino, value.st_mode, value.st_uid,
                value.st_gid, value.st_nlink, value.st_size, value.st_mtime_ns,
                value.st_ctime_ns, value.st_flags)

    native = ctypes.CDLL('/usr/lib/libSystem.B.dylib', use_errno=True).copyfile
    native.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_void_p, ctypes.c_uint32]
    native.restype = ctypes.c_int
    # CLONE_FORCE | ACL | NOFOLLOW_SRC | NOFOLLOW_DST: no full-copy fallback.
    if native(os.fsencode(source), os.fsencode(destination), None,
              (1 << 25) | (1 << 0) | (1 << 18) | (1 << 19)):
        raise OSError(ctypes.get_errno(), 'Native installer archive clone failed')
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
        raise ValueError('Installer archive changed or clone metadata differs')
    with destination.open('rb') as output:
        os.fsync(output.fileno())
    return {'cloned': True, 'logicalBytes': made.st_size}


if __name__ == '__main__':
    if len(sys.argv) != 3:
        raise ValueError('Exact source and destination required')
    print(json.dumps(clone_archive(Path(sys.argv[1]), Path(sys.argv[2]))))
