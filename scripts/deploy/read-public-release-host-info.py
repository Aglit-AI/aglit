#!/usr/bin/env python3
"""Read fixed Host identity bytes from the already hashed, held public Mac ZIP."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import plistlib
import stat
import sys
import zipfile


def main():
    if len(sys.argv) != 1:
        raise ValueError('Fixed public Host reader required')
    spec = importlib.util.spec_from_file_location(
        'shared_release_zip', Path(__file__).with_name('inspect-shared-release-zip.py'))
    shared_zip = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(shared_zip)
    with os.fdopen(3, 'rb', closefd=False) as held:
        before = os.fstat(held.fileno())
        if not stat.S_ISREG(before.st_mode) or not 0 < before.st_size <= 2 * 1024**3:
            raise ValueError('Bounded held public Host ZIP required')
        shared_zip.inspect(held, 'mac')
        held.seek(0)
        with zipfile.ZipFile(held) as archive:
            names = [
                'Contents/MacOS/Aglit AI',
                'Contents/Resources/app.asar',
                'Contents/Resources/customer-host-entry.json',
                'Contents/Info.plist',
                'Contents/_CodeSignature/CodeResources',
            ]
            files, entry, info = [], None, None
            for name in names:
                member = archive.getinfo('Aglit AI.app/' + name)
                mode = member.external_attr >> 16
                maximum = 1024**3 if name.endswith(('Aglit AI', 'app.asar')) else 1024**2
                if (member.is_dir() or stat.S_ISLNK(mode) or
                        stat.S_IFMT(mode) not in (0, stat.S_IFREG) or
                        not 0 < member.file_size <= maximum):
                    raise ValueError('Regular bounded public Host member required')
                digest, size, body = hashlib.sha256(), 0, bytearray()
                with archive.open(member) as source:
                    while chunk := source.read(131072):
                        size += len(chunk)
                        if size > member.file_size:
                            raise ValueError('Public Host member grew')
                        digest.update(chunk)
                        if name.endswith(('.json', '.plist')):
                            body.extend(chunk)
                if size != member.file_size:
                    raise ValueError('Complete public Host member required')
                files.append({'path': name, 'bytes': size, 'sha256': digest.hexdigest()})
                if name.endswith('customer-host-entry.json'):
                    entry = json.loads(body)
                elif name.endswith('Info.plist'):
                    info = plistlib.loads(body)
            if (not isinstance(info, dict) or info.get('CFBundleExecutable') != 'Aglit AI' or
                    info.get('CFBundleIdentifier') not in ('ai.aglit.desktop', 'ai.aglit.customer-host')):
                raise ValueError('Existing shared Host identity required')
            result = {'entry': entry, 'bundleId': info['CFBundleIdentifier'],
                      'version': info.get('CFBundleShortVersionString'), 'files': files}
    sys.stdout.write(json.dumps(result, separators=(',', ':')))


if __name__ == '__main__':
    try:
        main()
    except Exception:
        print('Public Host identity unavailable', file=sys.stderr)
        sys.exit(1)
