"""Fixed Codex Mac optional-alias proof, including ordinary signing changes.

Both registry artifacts must match the trusted release lock and reviewed packet.
Every original member is read and hashed; native prefixes are independently
derived from those actual public bytes. The caller's existing native validator
admits only its ordinary Mach-O signing fields. It must scan the returned
signature tail normally. No Codex binary, package hook or native tool is executed.
"""
import base64
import hashlib
import http.client
import json
from pathlib import Path
import re
import socket
import struct
import tarfile
import tempfile
import time
import urllib.request

_PACKET_SHA256 = '7adfd6c408fe7aaeaa81c91f80e8121bb3a8474848e12eb5b2a17c8b5f77de97'
_SCHEMA_SHA256 = 'd1cc702a94e4ab6173eb8b8fb28df523c496e1d7879420d3fa5fd5a5d3db5b09'
_WRAPPER = '@openai/codex'
_VERSION = '0.177.3'
_ALIAS = '@openai/codex-darwin-arm64'
_TARGET = _WRAPPER + '@' + _VERSION + '-darwin-arm64'
_INSTALLED = 'Contents/Resources/app.asar.unpacked/node_modules/' + _ALIAS + '/'
_MAXIMUM = 512 * 1024**2
_SIGNATURE_MAXIMUM = 16 * 1024**2


class ProofUnavailable(Exception):
    pass


def _need(value):
    if not value:
        raise ProofUnavailable('public-codex-macos-proof-unavailable')


def _sha(value):
    return hashlib.sha256(value).hexdigest()


def _unique(pairs):
    result = {}
    for key, value in pairs:
        _need(key not in result)
        result[key] = value
    return result


def _validate(rule, value):
    _need(set(rule) <= {'$schema', 'title', 'type', 'additionalProperties',
                       'required', 'properties', 'const', 'enum', 'pattern',
                       'minimum', 'maximum', 'minItems', 'maxItems', 'items', 'oneOf'})
    if 'oneOf' in rule:
        admitted = 0
        for candidate in rule['oneOf']:
            try:
                _validate(candidate, value)
                admitted += 1
            except ProofUnavailable:
                pass
        _need(admitted == 1)
        return
    if 'const' in rule:
        _need(type(value) is type(rule['const']) and value == rule['const'])
    if 'enum' in rule:
        _need(value in rule['enum'])
    kind = rule.get('type')
    if kind == 'object':
        _need(type(value) is dict and rule['additionalProperties'] is False
              and set(value) == set(rule['required']) == set(rule['properties']))
        for key, item in value.items():
            _validate(rule['properties'][key], item)
    elif kind == 'array':
        _need(type(value) is list and rule['minItems'] <= len(value) <= rule['maxItems'])
        for item in value:
            _validate(rule['items'], item)
    elif kind == 'integer':
        _need(type(value) is int and rule['minimum'] <= value <= rule['maximum'])
    elif kind == 'string':
        _need(type(value) is str and re.fullmatch(rule['pattern'], value))
    else:
        _need(kind is None and ('const' in rule or 'enum' in rule))


def _packet():
    parent = Path(__file__).parent
    with (parent / 'public-codex-macos-provenance.json').open('rb') as stream:
        raw = stream.read(65537)
    with (parent / 'public-codex-macos-provenance.schema.json').open('rb') as stream:
        grammar = stream.read(65537)
    _need(0 < len(raw) <= 65536 and _sha(raw) == _PACKET_SHA256
          and 0 < len(grammar) <= 65536 and _sha(grammar) == _SCHEMA_SHA256)
    value = json.loads(raw, object_pairs_hook=_unique)
    _validate(json.loads(grammar, object_pairs_hook=_unique), value)
    names = [row['path'] for row in value['files']]
    _need(len(names) == len(set(names)) == value['source']['entries'])
    return value


def _blocks(text, key, indent):
    pattern = r'^' + ' ' * indent + re.escape(key) + r':\n((?: {' + str(indent + 1) + r',}[^\n]*\n|\n)*)'
    return re.findall(pattern, text, re.M)


def _lock(lock_bytes, value):
    _need(type(lock_bytes) is bytes and 0 < len(lock_bytes) <= 4 * 1024**2)
    text = lock_bytes.decode('utf-8', errors='strict')
    importers = _blocks(text, 'packages/desktop-app', 2)
    _need(len(importers) == 1)
    dependencies = _blocks(importers[0], 'dependencies', 4)
    _need(len(dependencies) == 1 and len(re.findall(
        r"^      ['\"]?" + re.escape(_WRAPPER) + r"['\"]?:", dependencies[0], re.M)) == 1)
    _need(_blocks(dependencies[0], "'" + _WRAPPER + "'", 6) in (
        ['        specifier: ^' + _VERSION + '\n        version: ' + _VERSION + '\n'],
        ['        specifier: ' + _VERSION + '\n        version: ' + _VERSION + '\n'],
    ))
    packages = _blocks(text, 'packages', 0)
    for name, integrity, suffix in [
        (_WRAPPER + '@' + _VERSION, value['wrapper']['integrity'],
         "    engines: {node: '>=16'}\n    hasBin: true\n\n"),
        (_TARGET, value['source']['integrity'],
         "    engines: {node: '>=16'}\n    cpu: [arm64]\n    os: [darwin]\n\n"),
    ]:
        _need(sum(len(re.findall(r"^  ['\"]?" + re.escape(name) + r"['\"]?:", part, re.M))
                  for part in packages) == 1)
        _need([row for part in packages for row in _blocks(part, "'" + name + "'", 2)] == [
            '    resolution: {integrity: ' + integrity + '}\n' + suffix])
    snapshots = _blocks(text, 'snapshots', 0)
    _need(sum(len(re.findall(r"^  ['\"]?" + re.escape(_WRAPPER + '@' + _VERSION)
                            + r"['\"]?:", part, re.M)) for part in snapshots) == 1)
    selected = [row for part in snapshots for row in _blocks(part, "'" + _WRAPPER + '@' + _VERSION + "'", 2)]
    _need(len(selected) == 1)
    optional = _blocks(selected[0], 'optionalDependencies', 4)
    _need(len(optional) == 1 and len(re.findall(
        r"^      ['\"]?" + re.escape(_ALIAS) + r"['\"]?:", optional[0], re.M)) == 1
        and re.findall(r"^      '" + re.escape(_ALIAS) + r"': '([^'\n]+)'$", optional[0], re.M) == [_TARGET])


def _read_exact(stream, length):
    body = stream.read(length)
    _need(type(body) is bytes and len(body) == length)
    return body


def _native_source(stream, row):
    """Derive the same normalized source prefix, retaining exact public padding."""
    header = _read_exact(stream, 32)
    magic, cpu, subtype, kind, count, size = struct.unpack_from('<IIIIII', header)
    _need(magic == 0xfeedfacf and (cpu, subtype, kind) ==
          (row['cpu'], row['subtype'], row['machoKind'])
          and 0 < count <= 128 and 0 < size <= 1024**2 and 32 + size <= row['bytes'])
    commands = _read_exact(stream, size)
    whole = hashlib.sha256(header + commands)
    normalized = bytearray(header + commands)
    cursor, signature, linkedit = 32, None, None
    for _ in range(count):
        _need(cursor + 8 <= len(normalized))
        command, length = struct.unpack_from('<II', normalized, cursor)
        _need(length >= 8 and length % 8 == 0 and cursor + length <= len(normalized))
        if command == 0x1d:
            _need(signature is None and length == 16)
            signature = struct.unpack_from('<II', normalized, cursor + 8)
            struct.pack_into('<I', normalized, cursor + 12, 0)
        if command == 0x19 and normalized[cursor + 8:cursor + 24] == b'__LINKEDIT\0\0\0\0\0\0':
            _need(linkedit is None and length == 72)
            _, vm_size, file_offset, file_size = struct.unpack_from('<QQQQ', normalized, cursor + 24)
            linkedit = (vm_size, file_offset, file_size)
            struct.pack_into('<Q', normalized, cursor + 32, 0)
            struct.pack_into('<Q', normalized, cursor + 48, 0)
        cursor += length
    _need(cursor == len(normalized) and signature is not None and linkedit is not None)
    offset, signature_size = signature
    vm_size, file_offset, file_size = linkedit
    _need(len(normalized) <= file_offset <= offset == row['codePrefixBytes']
          and offset + signature_size == row['bytes'] and 12 <= signature_size <= _SIGNATURE_MAXIMUM
          and file_size == row['bytes'] - file_offset
          and vm_size in {((file_size + page - 1) // page) * page for page in (4096, 16384)})
    prefix = hashlib.sha256(normalized)
    remaining = offset - len(normalized)
    while remaining:
        body = _read_exact(stream, min(1024**2, remaining))
        prefix.update(body)
        whole.update(body)
        remaining -= len(body)
    tail = _read_exact(stream, signature_size)
    whole.update(tail)
    _need(not stream.read(1) and whole.hexdigest() == row['sha256']
          and prefix.hexdigest() == row['codePrefixSha256'])
    return tail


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


def _artifact(source, inspect):
    # URLs and complete bytes are fixed by the hash-pinned closed schema, and
    # their SHA512 must also match the actual trusted release lock above.
    deadline = time.monotonic() + 180
    with tempfile.TemporaryFile() as saved:
        count, digest, integrity = 0, hashlib.sha256(), hashlib.sha512()
        request = urllib.request.Request(source['url'], headers={'User-Agent': 'aglit-public-codex-inspector'})
        opener = urllib.request.build_opener(RegistryHandler())
        with opener.open(request, timeout=30) as response:
            _need(response.geturl() == source['url'])
            while True:
                body = response.read(1024**2)
                if not body:
                    break
                count += len(body)
                _need(count <= source['bytes'] and time.monotonic() < deadline)
                digest.update(body)
                integrity.update(body)
                saved.write(body)
        _need(count == source['bytes'] and digest.hexdigest() == source['sha256']
              and 'sha512-' + base64.b64encode(integrity.digest()).decode() == source['integrity'])
        saved.seek(0)
        entries, expanded, seen = 0, 0, set()
        with tarfile.open(fileobj=saved, mode='r|gz') as archive:
            for entry in archive:
                entries += 1
                expanded += entry.size
                _need(entry.isfile() and entries <= source['entries'] and 0 < entry.size <= _MAXIMUM
                      and expanded <= source['expandedBytes'] and time.monotonic() < deadline
                      and entry.name.startswith('package/') and entry.name not in seen
                      and all(part not in ('', '.', '..') for part in entry.name.split('/')))
                seen.add(entry.name)
                stream = archive.extractfile(entry)
                _need(stream is not None)
                with stream:
                    inspect(entry.name[len('package/'):], stream, entry.size)
        _need(entries == source['entries'] and expanded == source['expandedBytes']
              and time.monotonic() < deadline)


class Provenance:
    def __init__(self, lock_bytes):
        self.value = _packet()
        _lock(lock_bytes, self.value)
        self.lock_sha256 = _sha(lock_bytes)
        self.files = {_INSTALLED + row['path']: row for row in self.value['files']}
        self._signatures = None

    def applies(self, name, platform):
        return platform == 'mac' and type(name) is str and name in self.files

    def _sources(self):
        if self._signatures is not None:
            return self._signatures
        metadata = {}
        def wrapper(name, stream, length):
            _need(length <= 65536)
            body = _read_exact(stream, length)
            _need(not stream.read(1))
            if name == 'package.json':
                metadata.update(json.loads(body, object_pairs_hook=_unique))
        _artifact(self.value['wrapper'], wrapper)
        _need(metadata.get('name') == _WRAPPER and metadata.get('version') == _VERSION
              and type(metadata.get('optionalDependencies')) is dict
              and metadata['optionalDependencies'].get(_ALIAS) == 'npm:' + _TARGET)
        rows = {row['path']: row for row in self.value['files']}
        signatures, seen, package = {}, set(), {}
        def native(name, stream, length):
            row = rows.get(name)
            _need(row is not None and name not in seen and length == row['bytes'])
            seen.add(name)
            if row['format'] == 'macho':
                signatures[name] = _native_source(stream, row)
            else:
                digest, remaining, small = hashlib.sha256(), length, bytearray()
                while remaining:
                    body = _read_exact(stream, min(1024**2, remaining))
                    digest.update(body)
                    if name == 'package.json':
                        _need(length <= 65536)
                        small.extend(body)
                    remaining -= len(body)
                _need(not stream.read(1) and digest.hexdigest() == row['sha256'])
                if name == 'package.json':
                    package.update(json.loads(small, object_pairs_hook=_unique))
        _artifact(self.value['source'], native)
        _need(seen == set(rows) and package.get('name') == _WRAPPER
              and package.get('version') == _VERSION + '-darwin-arm64'
              and package.get('os') == ['darwin'] and package.get('cpu') == ['arm64'])
        self._signatures = signatures
        return signatures

    def admitted_prefix(self, name, stream, length, full_sha256, platform, macho_prefix):
        _need(self.applies(name, platform) and type(length) is int and 0 < length <= _MAXIMUM
              and type(full_sha256) is str and re.fullmatch('[a-f0-9]{64}', full_sha256)
              and callable(macho_prefix))
        signatures = self._sources()
        stream.seek(0)
        digest, remaining = hashlib.sha256(), length
        while remaining:
            body = _read_exact(stream, min(1024**2, remaining))
            digest.update(body)
            remaining -= len(body)
        _need(not stream.read(1) and digest.hexdigest() == full_sha256)
        row = self.files[name]
        if (length, full_sha256) == (row['bytes'], row['sha256']):
            return length
        _need(row['format'] == 'macho')
        expected = {**row, 'originalBytes': row['bytes'], 'originalSha256': row['sha256']}
        signature = signatures[row['path']]
        _need(len(signature) == row['bytes'] - row['codePrefixBytes'] <= _SIGNATURE_MAXIMUM)
        stream.seek(0)
        observed, offset = macho_prefix(stream, length, expected, original_signature_bytes=signature)
        _need(observed == row['codePrefixSha256'] and offset == row['codePrefixBytes'])
        return offset
