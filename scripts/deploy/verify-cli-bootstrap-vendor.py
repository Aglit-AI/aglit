#!/usr/bin/env python3
"""Compare a selected vendor tree with its exact public registry archive."""
import base64
import hashlib
import http.client
import io
import json
import os
from pathlib import Path
import re
import stat
import sys
import tarfile
import socket
import urllib.request


def connect_registry(address, timeout, source_address=None):
    host, port = address
    if host == 'registry.npmjs.org':
        # macOS can return a dozen unreachable IPv6 addresses before IPv4.
        # Give IPv4 one short attempt, keeping the normal resolver as fallback.
        try:
            ipv4 = socket.gethostbyname(host), port
            connection = socket.create_connection(ipv4, min(3, timeout), source_address)
        except OSError:
            pass
        else:
            connection.settimeout(timeout)
            return connection
    return socket.create_connection(address, timeout, source_address)


class RegistryConnection(http.client.HTTPSConnection):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        # Preserve the original hostname for SNI and certificate verification.
        self._create_connection = connect_registry


class RegistryHandler(urllib.request.HTTPSHandler):
    def https_open(self, request):
        return self.do_open(RegistryConnection, request)


def main():
    request = json.loads(sys.stdin.buffer.read(16385))
    name, version = request['name'], request['version']
    assert re.fullmatch(r'(?:@[a-z0-9-]+/)?[a-z0-9][a-z0-9._-]*', name)
    assert re.fullmatch(r'\d+\.\d+\.\d+', version)
    integrity = request['integrity']
    assert re.fullmatch(r'sha512-[A-Za-z0-9+/]{86}==', integrity)
    root = Path(request['directory'])
    assert root.is_absolute() and root.resolve() == root
    if os.name == 'nt':
        # Admission uses the original canonical local-drive spelling. Only then
        # use native extended paths for npm's deeply nested public vendor files.
        # This changes neither the selected tree nor the OS long-path policy.
        assert re.match(r'^[A-Za-z]:\\', str(root))
        root = Path('\\\\?\\' + str(root))
    url = 'https://registry.npmjs.org/' + name + '/-/' + name.split('/')[-1] + '-' + version + '.tgz'
    fetch = (urllib.request.build_opener(RegistryHandler()).open
             if sys.platform == 'darwin' else urllib.request.urlopen)
    with fetch(url, timeout=30) as response:
        assert response.url == url
        payload = response.read(16 * 1024**2 + 1)
    assert len(payload) <= 16 * 1024**2
    assert 'sha512-' + base64.b64encode(hashlib.sha512(payload).digest()).decode() == integrity
    expected = {}
    with tarfile.open(fileobj=io.BytesIO(payload), mode='r:gz') as archive:
        total = 0
        for member in archive:
            assert member.name.startswith('package/')
            relative = member.name[len('package/'):]
            parts = relative.split('/')
            assert all(part not in ('', '.', '..') for part in parts) and '\\' not in relative
            if member.isdir():
                continue
            if '.bin' in parts or relative.endswith(('.d.ts', '.map')):
                continue
            assert member.isfile() and relative not in expected
            total += member.size
            assert total <= 128 * 1024**2 and len(expected) < 15000
            expected[relative] = (member.size, hashlib.sha256(archive.extractfile(member).read()).hexdigest())
    actual = {}
    for directory, directories, files in os.walk(root, followlinks=False):
        directories[:] = [leaf for leaf in directories if leaf != '.bin' and (name == 'npm' or leaf != 'node_modules')]
        for leaf in directories:
            assert not (Path(directory) / leaf).is_symlink()
        for leaf in files:
            if leaf.endswith(('.d.ts', '.map')):
                continue
            file = Path(directory) / leaf
            before = file.lstat()
            assert stat.S_ISREG(before.st_mode) and not file.is_symlink()
            data = file.read_bytes()
            after = file.lstat()
            assert (before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns, before.st_ctime_ns) == (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns)
            actual[file.relative_to(root).as_posix()] = (len(data), hashlib.sha256(data).hexdigest())
    assert expected == actual, 'Official bootstrap vendor contents differ'
    manifest = json.loads((root / 'package.json').read_text(encoding='utf-8'))
    assert manifest['name'] == name and manifest['version'] == version
    print(json.dumps({'name': name, 'version': version, 'files': len(actual)}, separators=(',', ':')))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        classification = ('public-vendor-file-missing' if isinstance(error, FileNotFoundError) else
                          'public-vendor-input-mismatch' if isinstance(error, AssertionError) else
                          'public-vendor-verification-unavailable')
        print('Original public bootstrap vendor verification failed: ' + classification, file=sys.stderr)
        sys.exit(1)
