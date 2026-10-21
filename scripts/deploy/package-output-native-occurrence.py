#!/usr/bin/env python3
"""Read the original Darwin process start occurrence, without command arguments."""
import ctypes
import json
import os
import sys


class BsdInfo(ctypes.Structure):
    _fields_ = [(name, ctypes.c_uint32) for name in (
        'flags', 'status', 'xstatus', 'pid', 'parent', 'uid', 'gid', 'ruid',
        'rgid', 'saved_uid', 'saved_gid', 'reserved')]
    _fields_ += [('comm', ctypes.c_char * 16), ('name', ctypes.c_char * 32)]
    _fields_ += [(name, ctypes.c_uint32) for name in ('files', 'group', 'job_count', 'tty_device', 'tty_group')]
    _fields_ += [('nice', ctypes.c_int32), ('start_seconds', ctypes.c_uint64), ('start_microseconds', ctypes.c_uint64)]


def occurrence(pid):
    if sys.platform != 'darwin' or not 0 < pid <= 2147483647:
        raise ValueError('Native original process required')
    value = BsdInfo()
    native = ctypes.CDLL('/usr/lib/libproc.dylib', use_errno=True).proc_pidinfo
    native.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_uint64, ctypes.c_void_p, ctypes.c_int]
    native.restype = ctypes.c_int
    if (ctypes.sizeof(value) != 136 or native(pid, 3, 0, ctypes.byref(value), ctypes.sizeof(value)) != ctypes.sizeof(value)
            or value.pid != pid or value.uid != os.getuid() or value.start_seconds == 0
            or value.start_microseconds >= 1000000):
        raise ValueError('Original native process occurrence unavailable')
    return {'pid': value.pid, 'ppid': value.parent, 'pgid': value.group, 'uid': value.uid,
            'startSeconds': str(value.start_seconds), 'startMicroseconds': str(value.start_microseconds)}


if __name__ == '__main__':
    if len(sys.argv) != 2 or not sys.argv[1].isdigit():
        raise ValueError('Exact native PID required')
    print(json.dumps(occurrence(int(sys.argv[1]))))
