#!/usr/bin/env python3
"""Read one bounded build manifest from the caller's held public Mac ZIP FD."""
import importlib.util
import os
from pathlib import Path
import stat
import sys
import zipfile


def main():
    if len(sys.argv) != 1:
        raise ValueError('Fixed public build-info reader required')
    spec = importlib.util.spec_from_file_location(
        'shared_release_zip', Path(__file__).with_name('inspect-shared-release-zip.py'))
    shared_zip = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(shared_zip)
    with os.fdopen(3, 'rb', closefd=False) as held:
        before = os.fstat(held.fileno())
        if not stat.S_ISREG(before.st_mode) or not 0 < before.st_size <= 8 * 1024**3:
            raise ValueError('Bounded held public ZIP required')
        shared_zip.inspect(held, 'mac')
        held.seek(0)
        with zipfile.ZipFile(held) as archive:
            entry = archive.getinfo('Aglit AI.app/Contents/Resources/'
                                    'app.asar.unpacked/dist-electron/desktop-app/build-info.json')
            mode = entry.external_attr >> 16
            if (entry.is_dir() or stat.S_ISLNK(mode) or
                    stat.S_IFMT(mode) not in (0, stat.S_IFREG) or
                    not 0 < entry.file_size <= 1024 * 1024):
                raise ValueError('Regular bounded public build-info required')
            with archive.open(entry) as source:
                body = source.read(1024 * 1024 + 1)
            if len(body) != entry.file_size:
                raise ValueError('Public build-info length differs')
    # Retain the exact bytes for the parent to hash and parse; never execute them.
    sys.stdout.buffer.write(body)


if __name__ == '__main__':
    try:
        main()
    except Exception:
        print('Public release build-info unavailable', file=sys.stderr)
        sys.exit(1)
