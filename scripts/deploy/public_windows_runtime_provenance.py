"""Exact reviewed Windows runtime members from three immutable public releases."""
from functools import lru_cache
import hashlib
import json
from pathlib import Path
import re


_PACKET_SHA256 = '4560015b8d851a7f1444e55cff84e0708aa455caf984d4005e47851ad7f2ffd0'
_SOURCES = {
    'node-windows-22.18.0': (35400406, 'c95d8a7e1c99e669cc08c9f1176e068c1f50847c37908fcb8c35b62482366511', 1),
    'cloudflared-windows-2026.10.4': (55344848, '411b16d40c8d872243efeb52c550053d00af0a8a97fbb32e730fb8aba429eaa8', 1),
    'python-windows-3.12.8-20241205': (21157986, 'd09c2c3a978c2c42fad3b4ff8563f1305e7f3a626f410f671b6732ac7ec5b817', 212),
}


class ProofUnavailable(Exception):
    pass


def _need(value):
    if not value:
        raise ProofUnavailable('public-windows-runtime-proof-unavailable')


def _unique(pairs):
    result = {}
    for key, value in pairs:
        _need(key not in result)
        result[key] = value
    return result


def _path(value):
    return (type(value) is str and 0 < len(value) <= 2048
            and re.fullmatch(r'[A-Za-z0-9_@+.,() /-]+', value) is not None
            and all(part not in ('', '.', '..') for part in value.split('/')))


@lru_cache(maxsize=1)
def records():
    """No prefix matching or PE normalization: callers must hash the whole file."""
    try:
        raw = Path(__file__).with_name('public-windows-runtime-provenance.json').read_bytes()
        _need(0 < len(raw) <= 1024**2 and hashlib.sha256(raw).hexdigest() == _PACKET_SHA256)
        value = json.loads(raw, object_pairs_hook=_unique)
        _need(type(value) is dict and set(value) == {'kind', 'sources', 'files'}
              and value['kind'] == 'aglit-public-windows-runtime-v1'
              and type(value['sources']) is list and len(value['sources']) == 3
              and type(value['files']) is list and len(value['files']) == 214)
        sources = {}
        for row in value['sources']:
            _need(type(row) is dict and set(row) == {
                'id', 'vendor', 'version', 'url', 'bytes', 'sha256', 'checksumUrl'})
            name = row['id']
            _need(name in _SOURCES and name not in sources
                  and (row['bytes'], row['sha256']) == _SOURCES[name][:2]
                  and all(type(row[key]) is str and 0 < len(row[key]) <= 512
                          for key in ('vendor', 'version', 'url', 'checksumUrl')))
            sources[name] = row
        _need(set(sources) == set(_SOURCES))
        result, counts, python_rows, keys = {}, dict.fromkeys(_SOURCES, 0), [], set()
        for row in value['files']:
            _need(type(row) is dict and set(row) == {'member', 'source', 'sourceMember', 'bytes', 'sha256'})
            name, source, original = row['member'], row['source'], row['sourceMember']
            _need(_path(name) and _path(original) and source in sources
                  and name.casefold() not in keys and type(row['bytes']) is int
                  and 0 < row['bytes'] <= 2 * 1024**3 and type(row['sha256']) is str
                  and re.fullmatch('[a-f0-9]{64}', row['sha256']) is not None)
            keys.add(name.casefold())
            counts[source] += 1
            if source == 'node-windows-22.18.0':
                _need(name == 'resources/app.asar.unpacked/dist-electron/runtime/node.exe'
                      and original == 'node-v22.18.0-win-x64/node.exe')
            elif source == 'cloudflared-windows-2026.10.4':
                _need(name == 'resources/app.asar.unpacked/node_modules/cloudflared/bin/cloudflared.exe'
                      and original == 'cloudflared-windows-amd64.exe')
            else:
                _need(name == 'resources/python-standalone/' + original)
                python_rows.append({key: row[key] for key in ('member', 'sourceMember', 'bytes', 'sha256')})
            result[name] = {
                'format': 'exact', 'paths': [name], 'originalBytes': row['bytes'],
                'originalSha256': row['sha256'], 'sourceVendor': sources[source]['vendor'],
                'sourcePath': original,
            }
        _need(all(counts[name] == expected[2] for name, expected in _SOURCES.items()))
        canonical = json.dumps(sorted(python_rows, key=lambda row: row['member']),
                               sort_keys=True, separators=(',', ':')).encode()
        # Independent public-archive comparison fixed this complete finite list.
        _need(len(canonical) == 45133 and hashlib.sha256(canonical).hexdigest() ==
              'cd889faa9811247651055dd401b4cb6b9facd59ebeaaca8a1627e9b59fcceae7')
        return result
    except ProofUnavailable:
        raise
    except Exception:
        raise ProofUnavailable('public-windows-runtime-proof-unavailable') from None
