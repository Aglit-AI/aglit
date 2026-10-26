#!/usr/bin/env python3
"""Read-only privacy admission of an actual native guest ZIP, without installation."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import stat
import sys
import zipfile

spec = importlib.util.spec_from_file_location('release_scanner', Path(__file__).with_name('scan-github-release.py'))
scanner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(scanner)


def identity(value):
    # Windows path/handle ctime and mode projections differ. Bind their common
    # native object identity while requiring each complete projection be stable.
    return (value.st_dev, value.st_ino, value.st_size, value.st_mtime_ns,
            value.st_nlink, getattr(value, 'st_birthtime_ns', None))


def signature(value):
    return identity(value) + (value.st_ctime_ns, value.st_mode,
                              getattr(value, 'st_file_attributes', None))


def main():
    scanner.need(len(sys.argv) == 4, 'arguments')
    archive, platform, source = sys.argv[1:]
    scanner.need(platform in ('mac', 'win') and re.fullmatch('[a-f0-9]{40}', source), 'arguments')
    scanner.need(sys.platform == ('darwin' if platform == 'mac' else 'win32'), 'native-platform-required')
    file = Path(archive)
    scanner.need(file.is_absolute() and file.resolve() == file and not file.is_symlink(), 'canonical-release-archive')
    before = file.lstat()
    scanner.need(stat.S_ISREG(before.st_mode) and before.st_nlink == 1 and
                 not (getattr(before, 'st_file_attributes', 0) & 0x400) and
                 0 < before.st_size <= scanner.MAX_FILE, 'release-asset')
    scanner.TARGET_PLATFORM = platform
    scanner.configure_source(source)
    scanner.shared_zip.inspect(str(file), platform)
    with file.open('rb') as held:
        held_before = os.fstat(held.fileno())
        scanner.need(identity(before) == identity(held_before) and
                     stat.S_ISREG(held_before.st_mode) and held_before.st_nlink == 1 and
                     not (getattr(held_before, 'st_file_attributes', 0) & 0x400), 'release-asset-changed')
        digest = hashlib.sha256()
        while chunk := held.read(1024 * 1024):
            digest.update(chunk)
        held.seek(0)
        scanner.inspect_zip(held)
        held.seek(0)
        with zipfile.ZipFile(held) as zipped:
            marker = ('Aglit AI.app/Contents/Resources/' if platform == 'mac' else 'resources/') + 'app.asar.unpacked/dist-electron/desktop-app/build-info.json'
            scanner.need(zipped.getinfo(marker).file_size <= 1024 * 1024, 'bounded-build-info')
            info = json.loads(zipped.read(marker))
            scanner.need(info.get('gitCommit') == source and info.get('dirty') is False and
                         re.fullmatch('[a-f0-9]{64}', info.get('fingerprint', '')), 'desktop-source-binding')
        held_after, path_after = os.fstat(held.fileno()), file.lstat()
        scanner.need(signature(before) == signature(path_after) and
                     signature(held_before) == signature(held_after) and
                     identity(path_after) == identity(held_after), 'release-asset-changed')
    print(json.dumps({'kind': 'aglit-public-native-guest-privacy-v1', 'platform': platform,
                      'sourceCommit': source, 'archiveBytes': before.st_size, 'archiveSha256': digest.hexdigest()}, separators=(',', ':')))


if __name__ == '__main__':
    try:
        main()
    except scanner.Rejected as error:
        scanner.print_member_rejection(error)
        print('Native guest privacy rejected: ' + str(error), file=sys.stderr)
        sys.exit(1)
    except Exception:
        print('Native guest privacy rejected: inspection-incomplete', file=sys.stderr)
        sys.exit(1)
