"""Prove only exact public-source email spans in three unchanged Git binaries.

The existing native producer separately admits the qualified manifest, code
prefixes, publisher, dylibs and HTTPS qualification. No Git is executed. All
other bytes, privacy categories, encodings and artifacts remain fully scanned.
"""
import hashlib
import json
import pathlib
import re
import tarfile
import tempfile
import time
import urllib.parse
import urllib.request

_PACKET_SHA256 = '097af2388447b57eca804152e49c705621065322007f289b00493b59d0ea8d4d'
_SCHEMA_SHA256 = '915db1176bb5aa9f1ee655f3dec6d713d6785fa6253dbf9ab3084bc42e3dc13b'
_PREFIX = 'Contents/Resources/app.asar.unpacked/dist-electron/runtime/git/'
_FILES = frozenset(('bin/git', 'libexec/git-core/git-remote-http',
                    'libexec/git-core/git-remote-https'))
_EMAIL = re.compile(rb"[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,128}@[A-Za-z0-9][A-Za-z0-9.-]{0,190}\.[A-Za-z]{2,63}\b", re.I)

def _need(value):
    if not value:
        raise ValueError('Public portable Git source proof unavailable')

def _sha(value):
    return hashlib.sha256(value).hexdigest()

def _unique(pairs):
    value = {}
    for key, item in pairs:
        _need(key not in value)
        value[key] = item
    return value

def _validate(rule, value):
    # This fixed packet uses only this closed JSON Schema subset.
    _need(set(rule) <= {'$schema', 'title', 'type', 'additionalProperties',
                       'required', 'properties', 'const', 'enum', 'pattern',
                       'maxLength', 'minimum', 'maximum', 'minItems',
                       'maxItems', 'items'})
    if 'const' in rule:
        _need(type(value) is type(rule['const']) and value == rule['const'])
    if 'enum' in rule:
        _need(value in rule['enum'])
    kind = rule.get('type')
    if kind == 'object':
        _need(type(value) is dict and rule['additionalProperties'] is False
              and set(value) == set(rule['required'])
              and set(value) == set(rule['properties']))
        for key, item in value.items():
            _validate(rule['properties'][key], item)
    elif kind == 'array':
        _need(type(value) is list and rule['minItems'] <= len(value) <= rule['maxItems'])
        for item in value:
            _validate(rule['items'], item)
    elif kind == 'integer':
        _need(type(value) is int and rule['minimum'] <= value <= rule['maximum'])
    elif kind == 'string':
        _need(type(value) is str and len(value) <= rule.get('maxLength', 4096))
        if 'pattern' in rule:
            _need(re.fullmatch(rule['pattern'], value) is not None)
    else:
        _need(kind is None and ('const' in rule or 'enum' in rule))

def _packet():
    parent = pathlib.Path(__file__).parent
    with (parent / 'public-portable-git-source-ranges.schema.json').open('rb') as stream:
        schema_raw = stream.read(32769)
    with (parent / 'public-portable-git-source-ranges.json').open('rb') as stream:
        packet_raw = stream.read(32769)
    _need(0 < len(schema_raw) <= 32768 and _sha(schema_raw) == _SCHEMA_SHA256
          and 0 < len(packet_raw) <= 32768 and _sha(packet_raw) == _PACKET_SHA256)
    schema = json.loads(schema_raw, object_pairs_hook=_unique)
    packet = json.loads(packet_raw, object_pairs_hook=_unique)
    _validate(schema, packet)
    _need({row['path'] for row in packet['files']} == _FILES
          and len(packet['files']) == len(_FILES))
    return packet

class Provenance:
    def __init__(self):
        self._packet = _packet()
        self._files = {row['path']: row for row in self._packet['files']}
        self._sources = None

    def applies(self, logical, platform):
        return (platform == 'mac' and type(logical) is str
                and logical.startswith(_PREFIX)
                and logical[len(_PREFIX):] in self._files)

    def _source_members(self):
        if self._sources is not None:
            return self._sources
        expected = {}
        for row in self._files.values():
            for span in row['emails']:
                name = span['sourcePath']
                _need(name.startswith('git-2.56.0/')
                      and not any(p in ('', '.', '..') for p in name.split('/')))
                _need(name not in expected or expected[name] == span['sourceSha256'])
                expected[name] = span['sourceSha256']
        source = self._packet['source']
        request = urllib.request.Request(source['url'],
                         headers={'User-Agent': 'aglit-public-portable-git-inspector'})
        deadline = time.monotonic() + 180
        try:
            with tempfile.TemporaryFile() as saved:
                total, digest = 0, hashlib.sha256()
                with urllib.request.urlopen(request, timeout=30) as response:
                    final = urllib.parse.urlsplit(response.geturl())
                    _need(final.scheme == 'https' and final.hostname in
                          ('www.kernel.org', 'mirrors.edge.kernel.org', 'cdn.kernel.org')
                          and not any((final.username, final.password, final.port,
                                       final.query, final.fragment)))
                    while True:
                        chunk = response.read(1024 * 1024)
                        if not chunk:
                            break
                        total += len(chunk)
                        _need(total <= source['bytes'] and time.monotonic() < deadline)
                        digest.update(chunk)
                        saved.write(chunk)
                _need(total == source['bytes'] and digest.hexdigest() == source['sha256'])
                saved.seek(0)
                found, expanded = {}, 0
                with tarfile.open(fileobj=saved, mode='r:gz') as archive:
                    entries = archive.getmembers()
                    _need(len(entries) == source['entries'])
                    for entry in entries:
                        if entry.isfile():
                            _need(0 <= entry.size <= 16 * 1024**2)
                            expanded += entry.size
                        if entry.name not in expected:
                            continue
                        _need(entry.isfile() and entry.name not in found
                              and 0 < entry.size <= 2 * 1024**2)
                        stream = archive.extractfile(entry)
                        _need(stream is not None)
                        with stream:
                            body = stream.read(entry.size + 1)
                        _need(len(body) == entry.size
                              and _sha(body) == expected[entry.name])
                        found[entry.name] = body
                    _need(expanded == source['expandedBytes']
                          and set(found) == set(expected)
                          and time.monotonic() < deadline)
            self._sources = found
            return found
        except Exception:
            raise ValueError('Public portable Git source proof unavailable') from None

    def ranges(self, logical, body, platform):
        _need(self.applies(logical, platform) and type(body) is bytes)
        row = self._files[logical[len(_PREFIX):]]
        _need(len(body) == row['bytes'] and _sha(body) == row['sha256'])
        sources, result, last = self._source_members(), [], 0
        for span in row['emails']:
            begin, end = span['offset'], span['offset'] + span['bytes']
            original = sources[span['sourcePath']]
            at = span['sourceOffset']
            _need(last <= begin < end <= len(body)
                  and 0 <= at < at + span['bytes'] <= len(original))
            value = body[begin:end]
            _need(_EMAIL.fullmatch(value) is not None
                  and _sha(value) == span['sha256']
                  and value == original[at:at + span['bytes']])
            result.append((begin, end))
            last = end
        return result
