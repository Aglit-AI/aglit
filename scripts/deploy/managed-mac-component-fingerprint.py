#!/usr/bin/env python3
"""Read-only, bounded content identity for optional managed-host component reuse."""
import hashlib
import json
import os
from pathlib import Path
import stat
import signal
import sys


def fingerprint(root):
    records = []
    total = 0

    def visit(directory, relative='', depth=0):
        nonlocal total
        if depth > 24 or len(records) >= 512:
            raise ValueError('component inventory limit exceeded')
        before = directory.lstat()
        if not stat.S_ISDIR(before.st_mode):
            raise ValueError('component directory is not regular')
        entries = sorted(directory.iterdir(), key=lambda p: p.name)
        for entry in entries:
            name = relative + entry.name
            info = entry.lstat()
            mode = stat.S_IMODE(info.st_mode)
            if len(records) >= 512:
                raise ValueError('component inventory limit exceeded')
            if stat.S_ISDIR(info.st_mode):
                records.append([name, 'directory', mode])
                visit(entry, name + '/', depth + 1)
            elif stat.S_ISREG(info.st_mode):
                total += info.st_size
                if total > 1024 ** 3:
                    raise ValueError('component byte limit exceeded')
                digest = hashlib.sha256()
                with os.fdopen(os.open(entry, os.O_RDONLY | os.O_NOFOLLOW), 'rb') as handle:
                    opened = os.fstat(handle.fileno())
                    if (opened.st_dev, opened.st_ino, opened.st_size, opened.st_mtime_ns, opened.st_ctime_ns, opened.st_mode) != (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns, info.st_mode):
                        raise ValueError('component file changed before reading')
                    for block in iter(lambda: handle.read(1024 * 1024), b''):
                        digest.update(block)
                    after = os.fstat(handle.fileno())
                    if (opened.st_size, opened.st_mtime_ns, opened.st_ctime_ns) != (after.st_size, after.st_mtime_ns, after.st_ctime_ns):
                        raise ValueError('component file changed during reading')
                records.append([name, 'file', mode, info.st_size, digest.hexdigest()])
            else:
                raise ValueError('component contains a link or special file')
        after = directory.lstat()
        if (before.st_dev, before.st_ino, before.st_mtime_ns, before.st_ctime_ns) != (after.st_dev, after.st_ino, after.st_mtime_ns, after.st_ctime_ns):
            raise ValueError('component directory changed during reading')

    visit(Path(root))
    if not records:
        raise ValueError('component is empty')
    return hashlib.sha256(json.dumps(records, separators=(',', ':')).encode()).hexdigest()


if __name__ == '__main__':
    def expired(_signal, _frame):
        raise TimeoutError('component hash timed out')

    signal.signal(signal.SIGALRM, expired)
    signal.alarm(5)
    try:
        identity = fingerprint(sys.argv[1])
        if len(sys.argv) == 3:
            sys.exit(0 if identity == sys.argv[2] else 1)
        print(identity)
    except (OSError, ValueError, IndexError):
        # Missing, incomplete, unsafe or changing caches are ordinary cache misses.
        sys.exit(1)
