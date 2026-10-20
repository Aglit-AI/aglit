#!/usr/bin/env python3
"""Clone admitted Apple product trees without a full-copy fallback."""
import ctypes
import json
import os
from pathlib import Path
import stat
import sys
import time


def _aglit_native_clone_tree(source, destination):
    if sys.platform != 'darwin':
        raise ValueError('Native macOS cloning required')
    if (not source.is_absolute() or not destination.is_absolute()
            or source.resolve() != source or destination.parent.resolve() != destination.parent
            or os.path.lexists(destination)
            or source in destination.parents or destination in source.parents):
        raise ValueError('Separate canonical app paths required')
    root = source.lstat()
    parent = destination.parent.lstat()
    if (not stat.S_ISDIR(root.st_mode) or root.st_uid != os.getuid()
            or not stat.S_ISDIR(parent.st_mode) or parent.st_uid != os.getuid()
            or parent.st_mode & 0o077 or root.st_dev != parent.st_dev):
        raise ValueError('Original same-volume source and private output required')

    native = ctypes.CDLL('/usr/lib/libSystem.B.dylib', use_errno=True).copyfile
    native.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_void_p, ctypes.c_uint32]
    native.restype = ctypes.c_int
    # Darwin copyfile.h: ALL=ACL|STAT|XATTR|DATA; FORCE implies EXCL and
    # NOFOLLOW_SRC. Unlike Node's flags on the qualified runtime, native FORCE
    # cannot silently copy data when cloning is unavailable.
    metadata = (1 << 0) | (1 << 1) | (1 << 2)
    nofollow = (1 << 18) | (1 << 19)
    clone_force = (1 << 25) | (1 << 0) | nofollow
    counts = {'files': 0, 'directories': 0, 'symlinks': 0, 'logicalBytes': 0}
    visited = 0
    deadline = time.monotonic() + 120

    def stamp(value):
        return (value.st_dev, value.st_ino, value.st_mode, value.st_uid,
                value.st_gid, value.st_nlink, value.st_size,
                value.st_mtime_ns, value.st_ctime_ns, value.st_flags)

    def preserve_owner(original, after):
        made = after.lstat()
        # clonefile inherits the destination parent's group on APFS. An app
        # cloned below a root-group maintenance directory must retain staff.
        if (made.st_uid, made.st_gid) != (original.st_uid, original.st_gid):
            os.chown(after, original.st_uid, original.st_gid, follow_symlinks=False)

    def copy_native(before, after, flags):
        if native(os.fsencode(before), os.fsencode(after), None, flags):
            raise OSError(ctypes.get_errno(), 'Native controller clone failed')

    def visit(before, after, depth=0):
        nonlocal visited
        visited += 1
        if visited > 100000 or depth > 64 or time.monotonic() > deadline:
            raise ValueError('Controller clone inventory bound exceeded')
        original = before.lstat()
        if original.st_dev != root.st_dev:
            raise ValueError('Controller source crossed filesystem boundary')
        if stat.S_ISDIR(original.st_mode):
            after.mkdir(mode=0o700)
            preserve_owner(original, after)
            counts['directories'] += 1
            with os.scandir(before) as entries:
                for entry in entries:
                    visit(before / entry.name, after / entry.name, depth + 1)
            # Apply directory metadata after children, retaining native ACLs,
            # extended attributes and original modification times.
            copy_native(before, after, metadata | nofollow)
        elif stat.S_ISREG(original.st_mode) or stat.S_ISLNK(original.st_mode):
            copy_native(before, after, clone_force)
            preserve_owner(original, after)
            if stat.S_ISREG(original.st_mode):
                counts['files'] += 1
                counts['logicalBytes'] += original.st_size
                if counts['logicalBytes'] > 16 * 1024**3:
                    raise ValueError('Controller clone byte bound exceeded')
            else:
                counts['symlinks'] += 1
                if os.readlink(before) != os.readlink(after):
                    raise ValueError('Controller symlink changed')
        else:
            raise ValueError('Unsupported controller source entry')
        if stamp(before.lstat()) != stamp(original):
            raise ValueError('Controller source changed during cloning')
        made = after.lstat()
        if (stat.S_IFMT(made.st_mode) != stat.S_IFMT(original.st_mode)
                or stat.S_IMODE(made.st_mode) != stat.S_IMODE(original.st_mode)
                or made.st_uid != original.st_uid or made.st_gid != original.st_gid
                or made.st_mtime_ns != original.st_mtime_ns
                or made.st_flags != original.st_flags
                or (stat.S_ISREG(original.st_mode) and made.st_size != original.st_size)):
            raise ValueError('Controller clone metadata differs')

    visit(source, destination)
    return {'version': 1, 'method': 'native-copyfile-clone-force', **counts}


def clone_app(source, destination):
    # Keep the original controller admission unchanged for bundled recovery.
    if source.name != 'Aglit AI.app' or destination.name != 'Aglit AI.app':
        raise ValueError('Separate canonical app paths required')
    return _aglit_native_clone_tree(source, destination)


def clone_ios_product(source, destination):
    name = source.name
    if (name != destination.name
            or not (name == 'AglitAI.app' or (name.endswith('.dSYM') and name != '.dSYM'))):
        raise ValueError('Exact iOS app or symbol bundle required')
    return _aglit_native_clone_tree(source, destination)


if __name__ == '__main__':
    try:
        if len(sys.argv) == 4 and sys.argv[1] == '--ios-device-product':
            result = clone_ios_product(Path(sys.argv[2]), Path(sys.argv[3]))
        elif len(sys.argv) == 3:
            result = clone_app(Path(sys.argv[1]), Path(sys.argv[2]))
        else:
            raise ValueError('Exact source and output required')
        print(json.dumps(result))
    except (OSError, ValueError):
        # Do not disclose source contents, paths or native stderr. The original
        # assembly owner retains responsibility for its unsealed partial output.
        print(json.dumps({'error': 'native-controller-clone-unavailable'}))
        sys.exit(1)
