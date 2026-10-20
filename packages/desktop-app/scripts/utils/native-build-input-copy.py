#!/usr/bin/env python3
"""Clone one build input into a fresh private stage, never silently copy data."""
import ctypes
import json
import os
from pathlib import Path
import stat
import sys
import time


def clone_input(source, destination, profile):
    if (sys.platform != 'darwin' or profile not in ('package', 'recursive', 'python')
            or not source.is_absolute() or source.resolve() != source
            or not destination.is_absolute() or destination.parent.resolve() != destination.parent
            or os.path.lexists(destination) or source == destination
            or source in destination.parents or destination in source.parents):
        raise ValueError('Separate canonical build input and fresh output required')
    original_root, parent = source.lstat(), destination.parent.lstat()
    if (not stat.S_ISDIR(original_root.st_mode) or original_root.st_uid != os.getuid()
            or not stat.S_ISDIR(parent.st_mode) or parent.st_uid != os.getuid()
            or parent.st_mode & 0o077 or parent.st_dev != original_root.st_dev):
        raise ValueError('Owned same-volume input and private stage required')
    native = ctypes.CDLL('/usr/lib/libSystem.B.dylib', use_errno=True).copyfile
    native.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_void_p, ctypes.c_uint32]
    native.restype = ctypes.c_int
    nofollow = (1 << 18) | (1 << 19)
    clone_force = (1 << 25) | 1 | nofollow
    metadata = 1 | 2 | 4 | nofollow
    deadline = time.monotonic() + 120
    counts = {'files': 0, 'directories': 0, 'symlinks': 0, 'logicalBytes': 0, 'excluded': 0}
    visited = 0

    def stamp(value):
        return (value.st_dev, value.st_ino, value.st_mode, value.st_uid, value.st_gid,
                value.st_nlink, value.st_size, value.st_mtime_ns, value.st_ctime_ns, value.st_flags)

    def copy(before, after, flags):
        if native(os.fsencode(before), os.fsencode(after), None, flags):
            raise OSError(ctypes.get_errno(), 'Native build input clone refused')

    def visit(before, after, ancestors=(), depth=0):
        nonlocal visited
        visited += 1
        if visited > 100000 or depth > 64 or time.monotonic() > deadline:
            raise ValueError('Native build input inventory bound exceeded')
        link_stat = before.lstat()
        resolved = before
        if stat.S_ISLNK(link_stat.st_mode) and profile != 'python':
            resolved = before.resolve(strict=True)
        original = resolved.lstat()
        if original.st_uid != os.getuid() or original.st_dev != original_root.st_dev:
            raise ValueError('Build input owner or volume differs')
        if original.st_flags:
            raise ValueError('Flagged build input requires separate handling')
        if stat.S_ISDIR(original.st_mode):
            identity = (original.st_dev, original.st_ino)
            if identity in ancestors:
                raise ValueError('Build input symlink cycle')
            # The former recursive copier followed file links only; a directory
            # link failed copyFileSync. Keep that boundary outside package mode.
            if stat.S_ISLNK(link_stat.st_mode) and profile == 'recursive':
                raise ValueError('Recursive build input directory link unsupported')
            after.mkdir(mode=0o700)
            counts['directories'] += 1
            with os.scandir(resolved) as entries:
                for entry in entries:
                    skip = profile == 'recursive' and entry.name in ('node_modules', '.git')
                    skip = skip or profile == 'python' and (entry.name == '__pycache__'
                        or not entry.is_dir(follow_symlinks=False) and entry.name.endswith(('.pyc', '.pyo')))
                    if skip:
                        counts['excluded'] += 1
                        continue
                    visit(resolved / entry.name, after / entry.name, ancestors + (identity,), depth + 1)
            copy(resolved, after, metadata)
        elif stat.S_ISREG(original.st_mode):
            counts['files'] += 1
            counts['logicalBytes'] += original.st_size
            if counts['logicalBytes'] > 32 * 1024 ** 3:
                raise ValueError('Native build input byte bound exceeded')
            copy(resolved, after, clone_force)
        elif stat.S_ISLNK(original.st_mode) and profile == 'python':
            copy(resolved, after, clone_force)
            counts['symlinks'] += 1
            if os.readlink(resolved) != os.readlink(after):
                raise ValueError('Native build input link differs')
        else:
            raise ValueError('Unsupported build input entry')
        made = after.lstat()
        if (made.st_uid, made.st_gid) != (original.st_uid, original.st_gid):
            os.chown(after, original.st_uid, original.st_gid, follow_symlinks=False)
            made = after.lstat()
        if (stamp(before.lstat()) != stamp(link_stat) or stamp(resolved.lstat()) != stamp(original)
                or stat.S_IFMT(made.st_mode) != stat.S_IFMT(original.st_mode)
                or stat.S_IMODE(made.st_mode) != stat.S_IMODE(original.st_mode)
                or made.st_uid != original.st_uid or made.st_gid != original.st_gid
                or made.st_mtime_ns != original.st_mtime_ns or made.st_flags != original.st_flags
                or stat.S_ISREG(original.st_mode) and (made.st_size != original.st_size
                    or made.st_ino == original.st_ino or made.st_nlink != 1)):
            raise ValueError('Build input changed or clone metadata differs')

    visit(source, destination)
    return {'version': 1, 'method': 'native-copyfile-clone-force', **counts}


if __name__ == '__main__':
    try:
        if len(sys.argv) != 4:
            raise ValueError('Exact build input, output and profile required')
        print(json.dumps(clone_input(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3])))
    except (OSError, ValueError, RuntimeError):
        print(json.dumps({'error': 'native-build-input-clone-unavailable'}))
        sys.exit(1)
