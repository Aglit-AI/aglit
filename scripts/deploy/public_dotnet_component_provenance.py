"""Exact public NAudio components inside one authored Windows .NET bundle.

The caller supplies the held candidate and Git-admitted release project bytes.
Only six measured RSDS profile spans are returned; no executable is executed,
downloaded, rewritten, or granted a whole-file privacy exemption.
"""
from functools import lru_cache
import hashlib
import io
import json
from pathlib import Path
import re
import struct
import xml.etree.ElementTree as ET


SOURCE_PATHS = ('packages/desktop-app/native/windows-audio-capture-helper/WindowsAudioCaptureHelper.csproj',)
MEMBER = 'resources/app.asar.unpacked/dist-electron/desktop-app/native/WindowsAudioCaptureHelper.exe'
_PACKAGES = ('NAudio', 'NAudio.Asio', 'NAudio.Core', 'NAudio.Midi', 'NAudio.Wasapi', 'NAudio.WinMM')
_PACKET_SHA256 = 'd7b03e933fbc7fe8ee16b4c72898ac54e585f6804e07d01316c6bd79e370ef07'
_MARKER = bytes.fromhex('8b1202b96a612038727b930214d7a03213f5b9e6efae3318ee3b2dce24b36aae')
_MAX_FILE = 128 * 1024**2
_PROFILE = re.compile(rb'''(?:/Users/|[A-Z]:\\Users\\)[^\s/\\"'<>]{1,128}[\\/]''', re.I)


class ProofUnavailable(Exception):
    def __init__(self):
        super().__init__('public-dotnet-component-proof-unavailable')


def _need(value):
    if not value:
        raise ProofUnavailable()


def _sha(body):
    return hashlib.sha256(body).hexdigest()


def _unique(pairs):
    value = {}
    for key, item in pairs:
        _need(key not in value)
        value[key] = item
    return value


def _integer(value, lower, upper):
    return type(value) is int and lower <= value <= upper


def _digest(value):
    return type(value) is str and re.fullmatch('[a-f0-9]{64}', value) is not None


@lru_cache(maxsize=1)
def _packet():
    raw = Path(__file__).with_name('public-dotnet-component-provenance-windows.json').read_bytes()
    _need(0 < len(raw) <= 16384 and _sha(raw) == _PACKET_SHA256)
    value = json.loads(raw, object_pairs_hook=_unique)
    _need(type(value) is dict and set(value) == {
        'kind', 'platform', 'member', 'sourceProject', 'packageReference', 'bundleVersion', 'components'})
    _need(value['kind'] == 'aglit-public-dotnet-component-provenance-v1' and
          value['platform'] == 'win' and value['member'] == MEMBER and
          value['sourceProject'] == SOURCE_PATHS[0] and
          value['packageReference'] == {'include': 'NAudio', 'version': '2.2.1'} and
          type(value['bundleVersion']) is list and value['bundleVersion'] == [6, 0] and
          all(type(part) is int for part in value['bundleVersion']) and
          type(value['components']) is list and len(value['components']) == 6)
    seen = set()
    for row in value['components']:
        _need(type(row) is dict and set(row) == {
            'name', 'package', 'version', 'url', 'archiveBytes', 'archiveSha256',
            'sourceMember', 'bytes', 'sha256', 'codeView'})
        package = row['package']
        _need(type(package) is str and package in _PACKAGES and package not in seen)
        seen.add(package)
        member_root = 'lib/net6.0/' if package == 'NAudio' else 'lib/netstandard2.0/'
        _need(row['name'] == package + '.dll' and row['version'] == '2.2.1' and
              row['url'] == 'https://api.nuget.org/v3-flatcontainer/' + package.lower() +
              '/2.2.1/' + package.lower() + '.2.2.1.nupkg' and
              row['sourceMember'] == member_root + row['name'] and
              _integer(row['archiveBytes'], 1, 1024**2) and _digest(row['archiveSha256']) and
              _integer(row['bytes'], 1, 1024**2) and _digest(row['sha256']))
        cv = row['codeView']
        _need(type(cv) is dict and set(cv) == {
            'offset', 'bytes', 'pathBytes', 'pathSha256', 'profileOffset', 'profileBytes', 'profileSha256'})
        _need(_integer(cv['offset'], 0, row['bytes'] - 25) and
              _integer(cv['bytes'], 25, 4096) and cv['offset'] + cv['bytes'] <= row['bytes'] and
              _integer(cv['pathBytes'], 1, 2048) and cv['bytes'] == 24 + cv['pathBytes'] + 1 and
              _digest(cv['pathSha256']) and cv['profileOffset'] == cv['offset'] + 24 and
              type(cv['profileOffset']) is int and type(cv['profileBytes']) is int and
              cv['profileBytes'] == 15 and _digest(cv['profileSha256']))
    _need(seen == set(_PACKAGES))
    return value


def applies(name, platform):
    return type(name) is str and name == MEMBER and platform == 'win'


def _source_project(source, blobs):
    _need(type(source) is str and re.fullmatch('[a-f0-9]{40}', source) is not None and
          type(blobs) is dict and set(blobs) == set(SOURCE_PATHS))
    body = blobs[SOURCE_PATHS[0]]
    _need(type(body) is bytes and 0 < len(body) <= 16384 and
          b'<!DOCTYPE' not in body.upper() and b'<!ENTITY' not in body.upper())
    project = ET.fromstring(body)
    _need(project.tag == 'Project' and project.attrib == {'Sdk': 'Microsoft.NET.Sdk'})
    required = {'OutputType': 'Exe', 'TargetFramework': 'net8.0', 'ImplicitUsings': 'enable',
                'Nullable': 'enable', 'AssemblyName': 'WindowsAudioCaptureHelper',
                'RootNamespace': 'WindowsAudioCaptureHelper', 'PublishSingleFile': 'true',
                'SelfContained': 'true', 'RuntimeIdentifier': 'win-x64'}
    properties, packages = {}, []
    for group in project:
        _need(group.tag in ('PropertyGroup', 'ItemGroup') and not group.attrib)
        for item in group:
            if group.tag == 'PropertyGroup':
                _need(item.tag in required and item.tag not in properties and
                      not item.attrib and len(item) == 0)
                properties[item.tag] = (item.text or '').strip()
            else:
                _need(item.tag == 'PackageReference' and len(item) == 0 and
                      not (item.text or '').strip())
                packages.append(item.attrib)
    _need(properties == required and packages == [{'Include': 'NAudio', 'Version': '2.2.1'}])


class _Reader:
    def __init__(self, stream, length):
        self.stream, self.length = stream, length

    def at(self, offset, size):
        _need(_integer(offset, 0, self.length) and _integer(size, 0, 2 * 1024**2) and
              offset + size <= self.length)
        self.stream.seek(offset)
        body = self.stream.read(size)
        _need(type(body) is bytes and len(body) == size)
        return body

    def unpack(self, fmt, offset):
        return struct.unpack(fmt, self.at(offset, struct.calcsize(fmt)))

    def text(self, offset):
        start, size = offset, 0
        for shift in range(0, 35, 7):
            byte = self.at(offset, 1)[0]
            offset += 1
            size |= (byte & 127) << shift
            if byte < 128:
                break
        else:
            raise ProofUnavailable()
        _need(0 < size <= 1024 and offset - start == max(1, (size.bit_length() + 6) // 7))
        return self.at(offset, size).decode('utf-8'), offset + size


def _pe(reader, outer=False, certificate_size=None):
    _need(reader.at(0, 2) == b'MZ')
    pe, = reader.unpack('<I', 0x3c)
    _need(64 <= pe <= 1024**2 and reader.at(pe, 4) == b'PE\0\0')
    machine, sections = reader.unpack('<HH', pe + 4)
    optional_size, characteristics = reader.unpack('<HH', pe + 20)
    _need(1 <= sections <= 96 and characteristics & 2)
    optional = pe + 24
    magic, = reader.unpack('<H', optional)
    _need((machine, magic) in ((0x14c, 0x10b), (0x8664, 0x20b)))
    base = 96 if magic == 0x10b else 112
    _need(optional_size >= base + 16 * 8)
    directories, = reader.unpack('<I', optional + base - 4)
    headers, = reader.unpack('<I', optional + 60)
    table = optional + optional_size
    _need(directories == 16 and table + sections * 40 <= headers <= reader.length)
    ranges = []
    for number in range(sections):
        at = table + number * 40
        virtual_size, address, size, offset = reader.unpack('<IIII', at + 8)
        flags, = reader.unpack('<I', at + 36)
        if size:
            _need(headers <= offset and offset + size <= reader.length)
            ranges.append((offset, offset + size, address, flags))
    ordered = sorted(ranges)
    _need(ordered and all(a[1] <= b[0] for a, b in zip(ordered, ordered[1:])))
    virtual = sorted((r[2], r[2] + r[1] - r[0]) for r in ranges)
    _need(all(a[1] <= b[0] for a, b in zip(virtual, virtual[1:])))
    if outer:
        security = (reader.length, certificate_size) if certificate_size is not None else (0, 0)
        _need((machine, magic) == (0x8664, 0x20b) and not characteristics & 0x2000 and
              reader.unpack('<II', optional + base + 4 * 8) == security)
    return optional + base, ordered


def _raw_rva(ranges, rva, size):
    matches = [start + rva - address for start, end, address, _ in ranges
               if address <= rva and rva + size <= address + end - start]
    _need(len(matches) == 1)
    return matches[0]


def _bundle(reader, certificate_size=None):
    _, native = _pe(reader, outer=True, certificate_size=certificate_size)
    found, tail, offset = [], b'', 0
    while offset < reader.length:
        block = reader.at(offset, min(1024**2, reader.length - offset))
        window = tail + block
        at = window.find(_MARKER)
        while at >= 0:
            found.append(offset - len(tail) + at)
            _need(len(found) == 1)
            at = window.find(_MARKER, at + 1)
        tail = window[-31:]
        offset += len(block)
    _need(len(found) == 1)
    marker = found[0]
    _need(any(start <= marker - 8 and marker + 32 <= end and flags & 0x40000000
              for start, end, _, flags in native))
    header, = reader.unpack('<q', marker - 8)
    _need(native[-1][1] <= header < reader.length)
    major, minor, count = reader.unpack('<IIi', header)
    _need((major, minor) == (6, 0) and 1 <= count <= 1024)
    bundle_id, position = reader.text(header + 12)
    _need(re.fullmatch('[A-Za-z0-9_+=-]{1,128}', bundle_id) is not None)
    deps, deps_size, config, config_size, flags = reader.unpack('<qqqqQ', position)
    position += 40
    _need(flags == 0)
    entries, names = {}, set()
    for _ in range(count):
        offset, size, compressed, kind = reader.unpack('<qqqB', position)
        name, position = reader.text(position + 25)
        _need(re.fullmatch('[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)*', name) is not None and
              all(part not in ('.', '..') for part in name.split('/')) and name.lower() not in names)
        names.add(name.lower())
        _need(0 <= kind <= 5 and compressed == 0 and native[-1][1] <= offset and
              0 < size <= 64 * 1024**2 and offset + size <= header)
        entries[name] = (offset, size, kind)
    intervals = sorted((at, at + size) for at, size, _ in entries.values())
    padding = reader.length - position
    # SignTool aligns the certificate table to an eight-byte file offset.
    _need(padding == 0 or (certificate_size is not None and
                          0 < padding <= 7 and not any(reader.at(position, padding))))
    _need(all(a[1] <= b[0] for a, b in zip(intervals, intervals[1:])) and
          entries.get('WindowsAudioCaptureHelper.deps.json') == (deps, deps_size, 3) and
          entries.get('WindowsAudioCaptureHelper.runtimeconfig.json') == (config, config_size, 4))
    return entries


def _dependencies(reader, entries, components):
    offset, size, _ = entries['WindowsAudioCaptureHelper.deps.json']
    _need(size <= 2 * 1024**2)
    value = json.loads(reader.at(offset, size), object_pairs_hook=_unique)
    _need(type(value) is dict and type(value.get('libraries')) is dict and
          type(value.get('targets')) is dict and type(value.get('runtimeTarget')) is dict and
          value['runtimeTarget'].get('name') == '.NETCoreApp,Version=v8.0/win-x64')
    target = value['targets'].get(value['runtimeTarget']['name'])
    _need(type(target) is dict)
    expected = {row['package'] + '/2.2.1' for row in components}
    _need({key for key in value['libraries'] if key.startswith('NAudio')} == expected and
          {key for key in target if key.startswith('NAudio')} == expected)
    for row in components:
        key = row['package'] + '/2.2.1'
        library, runtime = value['libraries'][key], target[key]
        _need(type(library) is dict and library.get('type') == 'package' and
              library.get('path') == row['package'].lower() + '/2.2.1' and
              type(runtime) is dict and type(runtime.get('runtime')) is dict and
              set(runtime['runtime']) == {row['sourceMember']})


def _profile(component, row):
    _need(len(component) == row['bytes'] and _sha(component) == row['sha256'])
    reader = _Reader(io.BytesIO(component), len(component))
    directory, sections = _pe(reader)
    rva, size = reader.unpack('<II', directory + 6 * 8)
    _need(0 < size <= 28 * 64 and size % 28 == 0)
    offset = _raw_rva(sections, rva, size)
    records = []
    for at in range(offset, offset + size, 28):
        kind, amount, address, pointer = reader.unpack('<IIII', at + 12)
        if kind != 2:
            continue
        _need(24 < amount <= 4096 and pointer == _raw_rva(sections, address, amount))
        record = reader.at(pointer, amount)
        _need(record[:4] == b'RSDS' and record[-1:] == b'\0' and b'\0' not in record[24:-1])
        records.append((pointer, record))
    _need(len(records) == 1)
    pointer, record = records[0]
    cv = row['codeView']
    path = record[24:-1]
    _need(pointer == cv['offset'] and len(record) == cv['bytes'] and
          len(path) == cv['pathBytes'] and _sha(path) == cv['pathSha256'])
    matches = list(_PROFILE.finditer(path))
    _need(len(matches) == 1 and matches[0].start() == 0 and
          pointer + 24 == cv['profileOffset'] and len(matches[0][0]) == cv['profileBytes'] and
          _sha(matches[0][0]) == cv['profileSha256'])
    return cv['profileOffset'], cv['profileOffset'] + cv['profileBytes']


def proved_ranges(name, stream, length, source_commit, source_project_blobs, platform, *, certificate_start=None):
    """Return six public profile spans in the held candidate; restore its cursor.

    The source blobs must already be admitted from exactly source_commit by the
    caller's existing Git/source-envelope boundary. This function has no Git,
    process, network, installation, or independent release-admission authority.
    For signed helpers the caller verifies and scans the original signature.
    """
    position = None
    try:
        _need(applies(name, platform) and _integer(length, 1, _MAX_FILE))
        _source_project(source_commit, source_project_blobs)
        packet = _packet()
        position = stream.tell()
        _need(_integer(position, 0, length))
        if certificate_start is not None:
            _need(_integer(certificate_start, 1, length - 9) and certificate_start % 8 == 0)
        reader = _Reader(stream, length if certificate_start is None else certificate_start)
        certificate_size = None if certificate_start is None else length - certificate_start
        entries = _bundle(reader, certificate_size)
        _dependencies(reader, entries, packet['components'])
        result = []
        for row in packet['components']:
            entry = entries.get(row['name'])
            _need(entry is not None and entry[1:] == (row['bytes'], 1))
            begin, end = _profile(reader.at(entry[0], entry[1]), row)
            result.append((entry[0] + begin, entry[0] + end))
        result.sort()
        _need(len(result) == 6 and all(end - begin == 15 for begin, end in result) and
              all(a[1] <= b[0] for a, b in zip(result, result[1:])))
        return result
    except Exception:
        raise ProofUnavailable() from None
    finally:
        if position is not None:
            try:
                stream.seek(position)
            except Exception:
                raise ProofUnavailable() from None
