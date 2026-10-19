#!/usr/bin/env python3
"""Read an exact canonical macOS output volume's durable UUID; never mutate it."""
import ctypes
import json
import os
from pathlib import Path
import sys
import uuid


class Attributes(ctypes.Structure):
    _fields_ = [('count', ctypes.c_ushort), ('reserved', ctypes.c_ushort),
                ('common', ctypes.c_uint32), ('volume', ctypes.c_uint32),
                ('directory', ctypes.c_uint32), ('file', ctypes.c_uint32),
                ('fork', ctypes.c_uint32)]


def volume_uuid(path):
    if sys.platform != 'darwin' or not path.is_absolute() or path.resolve() != path:
        raise ValueError('Canonical native volume required')
    before = path.lstat()
    attrs = Attributes(5, 0, 0, 0x80040000, 0, 0, 0)  # ATTR_VOL_INFO | UUID
    result = ctypes.create_string_buffer(20)
    native = ctypes.CDLL('/usr/lib/libSystem.B.dylib', use_errno=True).getattrlist
    native.argtypes = [ctypes.c_char_p, ctypes.POINTER(Attributes), ctypes.c_void_p,
                       ctypes.c_size_t, ctypes.c_ulong]
    native.restype = ctypes.c_int
    if native(os.fsencode(path), ctypes.byref(attrs), result, len(result), 0):
        raise OSError(ctypes.get_errno(), 'Native volume identity unavailable')
    after = path.lstat()
    if (int.from_bytes(result.raw[:4], 'little') != 20
            or (before.st_dev, before.st_ino) != (after.st_dev, after.st_ino)
            or path.resolve() != path or result.raw[4:20] == bytes(16)):
        raise ValueError('Native volume identity changed')
    return str(uuid.UUID(bytes=result.raw[4:20]))


if __name__ == '__main__':
    try:
        if len(sys.argv) != 2:
            raise ValueError('Exact volume path required')
        print(json.dumps({'version': 1, 'volumeUuid': volume_uuid(Path(sys.argv[1]))}))
    except (OSError, ValueError):
        print(json.dumps({'error': 'native-volume-identity-unavailable'}))
        sys.exit(1)
