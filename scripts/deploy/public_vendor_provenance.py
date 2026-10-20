"""Admit immutable public vendor bytes; never infer publicity from a file name."""
import hashlib
from functools import lru_cache
import json
import re
from pathlib import Path
import struct
import tempfile
import time
import urllib.request
from urllib.parse import urlsplit
import zipfile


class VendorChanged(Exception):
    pass


def require(value):
    if not value:
        raise VendorChanged('public-vendor-content-changed')


def macho_prefix(stream, length, expected):
    stream.seek(0)
    header = stream.read(32)
    require(len(header) == 32)
    magic, cpu, subtype, kind, count, size = struct.unpack_from('<IIIIII', header)
    require(magic == 0xfeedfacf and (cpu, subtype, kind) ==
            (expected['cpu'], expected['subtype'], expected['machoKind']) and
            0 < count <= 128 and 0 < size <= 1024 * 1024 and 32 + size <= length)
    commands = stream.read(size)
    require(len(commands) == size)
    normalized = bytearray(header + commands)
    cursor, signature, linkedit = 32, None, None
    for _ in range(count):
        require(cursor + 8 <= len(normalized))
        command, command_size = struct.unpack_from('<II', normalized, cursor)
        require(command_size >= 8 and command_size % 8 == 0 and cursor + command_size <= len(normalized))
        if command == 0x1d:
            require(signature is None and command_size == 16)
            signature = struct.unpack_from('<II', normalized, cursor + 8)
            struct.pack_into('<I', normalized, cursor + 12, 0)
        if command == 0x19 and normalized[cursor + 8:cursor + 24] == b'__LINKEDIT\0\0\0\0\0\0':
            require(linkedit is None and command_size == 72)
            _, vm_size, file_offset, file_size = struct.unpack_from('<QQQQ', normalized, cursor + 24)
            linkedit = (vm_size, file_offset, file_size)
            struct.pack_into('<Q', normalized, cursor + 32, 0)
            struct.pack_into('<Q', normalized, cursor + 48, 0)
        cursor += command_size
    require(cursor == len(normalized) and signature is not None and linkedit is not None)
    offset, signature_size = signature
    vm_size, file_offset, file_size = linkedit
    require(len(normalized) <= file_offset <= offset and offset + signature_size == length and
            12 <= signature_size <= 16 * 1024 * 1024 and file_size == length - file_offset and
            vm_size in {((file_size + page - 1) // page) * page for page in (4096, 16384)})
    digest = hashlib.sha256(normalized)
    remaining = offset - len(normalized)
    while remaining:
        chunk = stream.read(min(1024 * 1024, remaining))
        require(chunk)
        digest.update(chunk)
        remaining -= len(chunk)
    prefix_digest = digest.hexdigest()
    if 'codePrefixSha256' in expected:
        require(prefix_digest == expected['codePrefixSha256'] and offset == expected['codePrefixBytes'])
    # The changing region must remain an ordinary bounded Apple signature. Its
    # actual bytes, including certificates and entitlements, are still scanned.
    blob = stream.read(signature_size)
    require(len(blob) == signature_size)
    magic, used, slots = struct.unpack_from('>III', blob)
    require(magic == 0xfade0cc0 and 0 < slots <= 64 and 12 + slots * 8 <= used <= len(blob))
    if any(blob[used:]):
        original = original_signature(expected)
        # macOS signing can zero the first unused byte while retaining the
        # old public allocation. The remaining padding must match every
        # immutable vendor byte; signing grants no new trust.
        padding = original[used:len(blob)]
        padding += bytes(len(blob) - used - len(padding))
        require(blob[used:] == padding or blob[used:] == b'\0' + padding[1:])
    ranges, identifiers = [], set()
    allowed = {0xfade0c00, 0xfade0c01, 0xfade0c02, 0xfade0b01, 0xfade7171, 0xfade7172}
    for index in range(slots):
        identifier, start = struct.unpack_from('>II', blob, 12 + index * 8)
        require(identifier not in identifiers and 12 + slots * 8 <= start and start + 8 <= used)
        identifiers.add(identifier)
        item, item_size = struct.unpack_from('>II', blob, start)
        require(item in allowed and item_size >= 8 and start + item_size <= used and
                not any(start < end and begin < start + item_size for begin, end in ranges))
        ranges.append((start, start + item_size))
    end = 12 + slots * 8
    for begin, finish in sorted(ranges):
        require(not any(blob[end:begin]))
        end = finish
    require(not any(blob[end:used]))
    return prefix_digest, offset


@lru_cache(maxsize=2)
def manifest(platform):
    require(platform in ('mac', 'win'))
    name = 'public-vendor-provenance.json' if platform == 'mac' else 'public-vendor-provenance-windows.json'
    value = json.loads(Path(__file__).with_name(name).read_text())
    require(value['kind'] == 'aglit-public-vendor-provenance-v1' and
            value.get('platform', 'mac') == platform and 0 < len(value['files']) <= 64)
    source = value['source']
    version = source.get('version')
    require(source.get('vendor') == 'electron' and isinstance(version, str) and
            re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', version) and
            re.fullmatch(r'[a-f0-9]{64}', source.get('sha256', '')))
    suffix = 'darwin-arm64' if platform == 'mac' else 'win32-x64'
    require(source.get('url') == 'https://github.com/electron/electron/releases/download/v' +
            version + '/electron-v' + version + '-' + suffix + '.zip')
    return value


_signatures = {}


def original_signature(row):
    key = row['originalSha256']
    if key in _signatures:
        return _signatures[key]
    try:
        source = manifest('mac')['source']
        url = urlsplit(source['url'])
        require(url.scheme == 'https' and url.hostname == 'github.com' and
                url.path.startswith('/electron/electron/releases/download/') and
                not any((url.username, url.password, url.query, url.fragment)))
        request = urllib.request.Request(source['url'], headers={'User-Agent': 'aglit-release-vendor-inspector'})
        deadline = time.monotonic() + 180
        with tempfile.TemporaryFile() as archive:
            digest, total = hashlib.sha256(), 0
            with urllib.request.urlopen(request, timeout=30) as response:
                while True:
                    chunk = response.read(1024 * 1024)
                    if not chunk:
                        break
                    total += len(chunk)
                    require(total <= 512 * 1024**2 and time.monotonic() < deadline)
                    digest.update(chunk)
                    archive.write(chunk)
            require(digest.hexdigest() == source['sha256'])
            archive.seek(0)
            with zipfile.ZipFile(archive) as zipped:
                entries = [entry for entry in zipped.infolist() if entry.filename == row['sourcePath']]
                require(len(entries) == 1 and entries[0].file_size == row['originalBytes'])
                digest, at, tail = hashlib.sha256(), 0, []
                with zipped.open(entries[0]) as body:
                    while True:
                        chunk = body.read(1024 * 1024)
                        if not chunk:
                            break
                        digest.update(chunk)
                        begin = max(0, row['codePrefixBytes'] - at)
                        if begin < len(chunk):
                            tail.append(chunk[begin:])
                        at += len(chunk)
                        require(at <= row['originalBytes'] and time.monotonic() < deadline)
                require(at == row['originalBytes'] and digest.hexdigest() == key)
                result = b''.join(tail)
                require(len(result) == at - row['codePrefixBytes'] and len(result) <= 16 * 1024**2)
        _signatures[key] = result
        return result
    except Exception:
        # Do not return redirect URLs, download errors or local temporary paths.
        raise VendorChanged('public-vendor-proof-unavailable') from None


@lru_cache(maxsize=2)
def records(platform):
    value = manifest(platform)
    result = {}
    for row in value['files']:
        require(row['format'] in ('exact', 'macho') and
                (platform == 'mac' or row['format'] == 'exact') and
                0 < row['originalBytes'] <= 2 * 1024**3)
        for name in row['paths']:
            require(isinstance(name, str) and name not in result)
            result[name] = row
    return result


def applies(name, platform):
    return name in records(platform)


def admitted_prefix(name, stream, length, full_sha256, platform):
    row = records(platform).get(name)
    require(row is not None)
    if length == row['originalBytes'] and full_sha256 == row['originalSha256']:
        return length
    require(row['format'] == 'macho')
    digest, offset = macho_prefix(stream, length, row)
    require(digest == row['codePrefixSha256'] and offset == row['codePrefixBytes'])
    return offset
