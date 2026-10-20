"""Exact official Node archive provenance; no directory or runtime exemption."""
from functools import lru_cache
import hashlib
import json
from pathlib import Path
import re
import tarfile
import tempfile
import time
import urllib.request


def require(value):
    if not value:
        raise ValueError('public-vendor-content-changed')


@lru_cache(maxsize=1)
def packet():
    def unique(pairs):
        value = {}
        for key, item in pairs:
            require(key not in value)
            value[key] = item
        return value
    raw = Path(__file__).with_name('public-node-provenance.json').read_bytes()
    require(0 < len(raw) <= 16384)
    value = json.loads(raw, object_pairs_hook=unique)
    require(type(value) is dict and set(value) == {'kind', 'platform', 'source', 'file'} and
            value['kind'] == 'aglit-public-node-provenance-v1' and value['platform'] == 'mac')
    source, row = value['source'], value['file']
    require(type(source) is dict and set(source) == {'vendor', 'version', 'url', 'bytes', 'sha256'} and
            source['vendor'] == 'nodejs' and re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', source['version']) and
            source['url'] == 'https://nodejs.org/dist/v' + source['version'] + '/node-v' +
            source['version'] + '-darwin-arm64.tar.gz' and type(source['bytes']) is int and
            0 < source['bytes'] <= 128 * 1024**2 and re.fullmatch('[a-f0-9]{64}', source['sha256']))
    require(type(row) is dict and set(row) == {'format', 'sourcePath', 'paths', 'cpu', 'subtype',
            'machoKind', 'originalBytes', 'originalSha256', 'codePrefixSha256', 'codePrefixBytes'} and
            row['format'] == 'macho' and row['sourcePath'] == 'node-v' + source['version'] + '-darwin-arm64/bin/node' and
            row['paths'] == ['Aglit AI.app/Contents/Resources/app.asar.unpacked/dist-electron/runtime/node'] and
            (row['cpu'], row['subtype'], row['machoKind']) == (0x100000c, 0, 2) and
            type(row['originalBytes']) is int and type(row['codePrefixBytes']) is int and
            0 < row['codePrefixBytes'] < row['originalBytes'] <= 256 * 1024**2 and
            row['originalBytes'] - row['codePrefixBytes'] <= 16 * 1024**2 and
            re.fullmatch('[a-f0-9]{64}', row['originalSha256']) and
            re.fullmatch('[a-f0-9]{64}', row['codePrefixSha256']))
    return value


def records():
    row = {**packet()['file'], 'sourceVendor': 'nodejs'}
    return {name: row for name in row['paths']}


@lru_cache(maxsize=1)
def signature():
    """Fetch original padding only after full official archive/member verification."""
    value = packet()
    source, row = value['source'], value['file']
    deadline = time.monotonic() + 180
    request = urllib.request.Request(source['url'], headers={'User-Agent': 'aglit-release-node-inspector'})
    with tempfile.TemporaryFile() as saved:
        digest, size = hashlib.sha256(), 0
        with urllib.request.urlopen(request, timeout=30) as response:
            while chunk := response.read(1024 * 1024):
                size += len(chunk)
                require(size <= source['bytes'] and time.monotonic() < deadline)
                digest.update(chunk)
                saved.write(chunk)
        require(size == source['bytes'] and digest.hexdigest() == source['sha256'])
        saved.seek(0)
        matches, result, entries, expanded = 0, None, 0, 0
        with tarfile.open(fileobj=saved, mode='r|gz') as archive:
            for entry in archive:
                entries += 1
                expanded += entry.size
                require(entries <= 50000 and 0 <= entry.size <= 256 * 1024**2 and
                        expanded <= 2 * 1024**3 and time.monotonic() < deadline)
                if entry.name != row['sourcePath']:
                    continue
                matches += 1
                require(matches == 1 and entry.isfile() and entry.size == row['originalBytes'])
                digest, size, tail = hashlib.sha256(), 0, []
                body = archive.extractfile(entry)
                require(body is not None)
                with body:
                    while chunk := body.read(1024 * 1024):
                        require(size + len(chunk) <= entry.size and time.monotonic() < deadline)
                        digest.update(chunk)
                        begin = max(0, row['codePrefixBytes'] - size)
                        if begin < len(chunk):
                            tail.append(chunk[begin:])
                        size += len(chunk)
                require(size == entry.size and digest.hexdigest() == row['originalSha256'])
                result = b''.join(tail)
                require(len(result) == row['originalBytes'] - row['codePrefixBytes'])
        require(matches == 1 and result is not None)
        return result
