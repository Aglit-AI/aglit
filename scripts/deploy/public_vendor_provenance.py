"""Admit immutable public vendor bytes; never infer publicity from a file name."""
import hashlib
import io
import base64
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
import importlib.util

_node_spec = importlib.util.spec_from_file_location('release_public_node', Path(__file__).with_name('public_node_provenance.py'))
public_node = importlib.util.module_from_spec(_node_spec)
_node_spec.loader.exec_module(public_node)
_windows_runtime_spec = importlib.util.spec_from_file_location('release_public_windows_runtime', Path(__file__).with_name('public_windows_runtime_provenance.py'))
public_windows_runtime = importlib.util.module_from_spec(_windows_runtime_spec)
_windows_runtime_spec.loader.exec_module(public_windows_runtime)


@lru_cache(maxsize=1)
def cloudflared_macos():
    # Windows' closed inspector capsule does not load Mac-only source inputs.
    spec = importlib.util.spec_from_file_location('release_public_cloudflared', Path(__file__).with_name('public_cloudflared_macos_provenance.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class VendorChanged(Exception):
    pass


def require(value):
    if not value:
        raise VendorChanged('public-vendor-content-changed')


def macho_prefix(stream, length, expected, original_signature_bytes=None):
    if original_signature_bytes is not None:
        require(type(original_signature_bytes) is bytes and
                12 <= len(original_signature_bytes) <= 16 * 1024**2 and
                type(expected.get('originalBytes')) is int and
                type(expected.get('codePrefixBytes')) is int and
                len(original_signature_bytes) ==
                expected['originalBytes'] - expected['codePrefixBytes'])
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
        original = (original_signature(expected) if original_signature_bytes is None
                    else original_signature_bytes)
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



# Exact public open-computer-use 1.1.3 universal members from the release lock.
_OPEN_COMPUTER_USE_UNIVERSAL = {
    '973eae63d46f06c067783ed4e9655ba0a134691f5f238ba4b8d5dae53469851b': (7045536,
        ((16777223, 3, 16384, 3611216, 14), (16777228, 0, 3637248, 3408288, 14))),
    '76b9d1f677a7cef67bfde178de3e66f2d987f9111dcba60dcb22a68cba91589a': (205488,
        ((16777223, 3, 16384, 81328, 14), (16777228, 0, 98304, 107184, 14))),
    '85bb75b50b8d4314ceb03751f43bc1a750bd1d209bf7215eac1b176df2a9b116': (6404608,
        ((16777223, 3, 16384, 3292816, 14), (16777228, 0, 3309568, 3095040, 14))),
    '3a4d989cbe6b5a48f3ac42728b0665e5267a6d520aa22c0870ff885c631edb70': (6529152,
        ((16777223, 3, 16384, 3344064, 14), (16777228, 0, 3375104, 3154048, 14))),
    '9bf809577824ffe38b36c35270e73c864581e2314d964aa639e329019b1b2dc0': (7220048,
        ((16777223, 3, 16384, 3706816, 14), (16777228, 0, 3735552, 3484496, 14))),
}

def macho_source_record(stream, length, full_sha256):
    """Derive native metadata only from a caller's completely proven public file."""
    require(type(length) is int and 32 <= length <= 2 * 1024**3 and
            type(full_sha256) is str and re.fullmatch('[a-f0-9]{64}', full_sha256))
    stream.seek(0)
    header = stream.read(32)
    require(len(header) == 32)
    if (header[:4] == b'\xca\xfe\xba\xbe' and full_sha256 in _OPEN_COMPUTER_USE_UNIVERSAL
            and length == _OPEN_COMPUTER_USE_UNIVERSAL[full_sha256][0]):
        # The two slices of this exact public open-computer-use 1.1.3 member
        # remain universal after signing; prove each with the existing thin parser.
        stream.seek(0)
        body = stream.read(length + 1)
        require(len(body) == length and hashlib.sha256(body).hexdigest() == full_sha256
                and struct.unpack_from('>II', body) == (0xcafebabe, 2))
        shapes = _OPEN_COMPUTER_USE_UNIVERSAL[full_sha256][1]
        rows = []
        cursor = 48
        for index, shape in enumerate(shapes):
            require(struct.unpack_from('>IIIII', body, 8 + 20 * index) == shape)
            cpu, subtype, offset, size, alignment = shape
            require(not any(body[cursor:offset]))
            part = body[offset:offset + size]
            row = macho_source_record(io.BytesIO(part), size, hashlib.sha256(part).hexdigest())
            require((row['cpu'], row['subtype']) == (cpu, subtype))
            rows.append({'shape': shape, 'native': row})
            cursor = offset + size
        require(cursor == length)
        return {'format': 'macho-fat-open-computer-use-1.1.3',
                'sourceBytes': length, 'sourceSha256': full_sha256, 'slices': rows,
                'originalSignatureBytes': b''.join(row['native']['originalSignatureBytes'] for row in rows)}
    if header[:4] == b'\xca\xfe\xba\xbe':
        # Only this immutable public fsevents 2.3.3 FAT member is projected.
        # The ARM64 archive stages its exact ARM slice before ASAR/signing.
        require(length == 163626 and full_sha256 ==
                '40f2f51199e4f5fc46fa6b985fb3461bb63e6cd86c62bfa9bcee45ed4438d5fb')
        stream.seek(0)
        body = stream.read(length + 1)
        require(len(body) == length and hashlib.sha256(body).hexdigest() == full_sha256 and
                struct.unpack_from('>I', body, 4)[0] == 2 and
                struct.unpack_from('>IIIII', body, 8) == (16777223, 3, 16384, 81088, 14) and
                struct.unpack_from('>IIIII', body, 28) == (16777228, 0, 98304, 65322, 14))
        arm = body[98304:]
        arm_sha256 = hashlib.sha256(arm).hexdigest()
        require(len(arm) == 65322 and arm_sha256 ==
                '60ecfd7939025ecf4228a83ffa27d9fc671469a8749075cf0fad10f276ffb651')
        row = macho_source_record(io.BytesIO(arm), len(arm), arm_sha256)
        return row | {'sourceBytes': length, 'sourceSha256': full_sha256}
    magic, cpu, subtype, kind, count, size = struct.unpack_from('<IIIIII', header)
    require(magic == 0xfeedfacf and cpu in (0x1000007, 0x100000c) and
            kind in (2, 6, 8) and 0 < count <= 128 and
            0 < size <= 1024 * 1024 and 32 + size <= length)
    commands = stream.read(size)
    require(len(commands) == size)
    cursor, signature = 0, None
    for _ in range(count):
        require(cursor + 8 <= size)
        command, command_size = struct.unpack_from('<II', commands, cursor)
        require(command_size >= 8 and command_size % 8 == 0 and
                cursor + command_size <= size)
        if command == 0x1d:
            require(signature is None and command_size == 16)
            signature = struct.unpack_from('<II', commands, cursor + 8)
        cursor += command_size
    require(cursor == size and signature is not None)
    offset, signature_size = signature
    require(32 + size <= offset and offset + signature_size == length and
            12 <= signature_size <= 16 * 1024**2)
    stream.seek(offset)
    original = stream.read(signature_size + 1)
    require(len(original) == signature_size)
    row = {'format': 'macho', 'cpu': cpu, 'subtype': subtype, 'machoKind': kind,
           'originalBytes': length, 'originalSha256': full_sha256,
           'codePrefixBytes': offset}
    digest, observed = macho_prefix(stream, length, row,
                                     original_signature_bytes=original)
    require(observed == offset)
    return row | {'codePrefixSha256': digest, 'originalSignatureBytes': original,
                  'sourceBytes': length, 'sourceSha256': full_sha256}

def macho_universal_profile_ranges(stream, length, expected):
    """Only upstream build-path spans in the exact signed public universal helper."""
    pin = _OPEN_COMPUTER_USE_UNIVERSAL.get(expected.get('sourceSha256'))
    require(expected.get('format') == 'macho-fat-open-computer-use-1.1.3'
            and pin is not None and expected.get('sourceBytes') == pin[0]
            and abs(length - pin[0]) <= 196608 and len(expected['slices']) == 2)
    stream.seek(0)
    body = stream.read(length + 1)
    require(len(body) == length and struct.unpack_from('>II', body) == (0xcafebabe, 2))
    cursor, ranges = 48, []
    pattern = re.compile(rb'(?:/Users/|/home/|[A-Z]:\\Users\\)[^\s/\\"\'<>]{1,128}[\\/]', re.I)
    for index, original in enumerate(expected['slices']):
        cpu, subtype, offset, size, alignment = struct.unpack_from('>IIIII', body, 8 + index * 20)
        old_cpu, old_subtype, old_offset, old_size, old_alignment = original['shape']
        require(tuple(original['shape']) == pin[1][index]
                and (cpu, subtype, alignment) == (old_cpu, old_subtype, old_alignment)
                and alignment == 14 and offset == ((cursor + 16383) // 16384) * 16384
                and abs(size - old_size) <= 65536 and size > 32
                and offset + size <= length and not any(body[cursor:offset]))
        row = original['native']
        digest, prefix = macho_prefix(io.BytesIO(body[offset:offset + size]), size, row,
                                      original_signature_bytes=row['originalSignatureBytes'])
        require(digest == row['codePrefixSha256'] and prefix == row['codePrefixBytes'])
        ranges.extend((offset + item.start(), offset + item.end())
                      for item in pattern.finditer(body[offset:offset + prefix]))
        # One measured six-byte email-shaped instruction sequence also occurs
        # in the completely proved public ARM slice. No other email is admitted.
        email = re.compile(rb"[A-Za-z0-9.!#$%&'*+/=?^_\x60{|}~-]{1,128}@[A-Za-z0-9][A-Za-z0-9.-]{0,190}\.[A-Za-z]{2,63}\b", re.I)
        for item in email.finditer(body[offset:offset + prefix]):
            if len(item[0]) == 6 and hashlib.sha256(item[0]).hexdigest() == (
                    '7e1c47a35fb88a8a306253436b8fdf26abebd2f36b66d22ef45a5a10722eceda'):
                ranges.append((offset + item.start(), offset + item.end()))
        cursor = offset + size
    require(cursor == length and 0 < len(ranges) <= 4096)
    return tuple(sorted(ranges))


@lru_cache(maxsize=1)
def electron_archive():
    # One immutable verified public archive serves all of its signed members.
    # Re-fetching it per member needlessly repeats downloads and API quota use.
    source = manifest('mac')['source']
    url = urlsplit(source['url'])
    require(url.scheme == 'https' and url.hostname == 'github.com' and
            url.path.startswith('/electron/electron/releases/download/') and
            not any((url.username, url.password, url.query, url.fragment)))
    request = urllib.request.Request(source['url'], headers={'User-Agent': 'aglit-release-vendor-inspector'})
    deadline = time.monotonic() + 180
    digest, total, chunks = hashlib.sha256(), 0, []
    with cloudflared_macos().open_public_release(request, deadline) as response:
        while chunk := response.read(1024 * 1024):
            total += len(chunk)
            require(total <= 512 * 1024**2 and time.monotonic() < deadline)
            digest.update(chunk)
            chunks.append(chunk)
    require(digest.hexdigest() == source['sha256'])
    return b''.join(chunks)


def original_signature(row):
    key = row['originalSha256']
    if key in _signatures:
        return _signatures[key]
    try:
        if row.get('sourceVendor') == 'nodejs':
            require(row == public_node.records().get(row['paths'][0]))
            result = public_node.signature()
            _signatures[key] = result
            return result
        if row.get('sourceVendor') == 'cloudflare':
            public_cloudflared = cloudflared_macos()
            require(row == public_cloudflared.records().get(row['paths'][0]))
            result = public_cloudflared.signature()
            _signatures[key] = result
            return result
        deadline = time.monotonic() + 180
        with io.BytesIO(electron_archive()) as archive:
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


SOURCE_LOCK_BYTES = None

def configure_source_lock(value):
    global SOURCE_LOCK_BYTES
    require(type(value) is bytes and 0 < len(value) <= 4 * 1024**2)
    SOURCE_LOCK_BYTES = value
    anthropic_windows_records.cache_clear()
    records.cache_clear()


@lru_cache(maxsize=1)
def anthropic_windows_records():
    # This fixed npm source is separate from Electron's ZIP/signature provenance.
    # No name, directory, prefix or package family grants public admission.
    def closed(value, keys):
        require(type(value) is dict and set(value) == set(keys))

    def unique(pairs):
        value = {}
        for key, item in pairs:
            require(key not in value)
            value[key] = item
        return value

    packet = Path(__file__).with_name('public-anthropic-windows-provenance.json')
    raw = packet.read_bytes()
    require(0 < len(raw) <= 16384)
    value = json.loads(raw, object_pairs_hook=unique)
    closed(value, ('kind', 'platform', 'sourceLock', 'sources', 'file', 'wrapper'))
    require(value['kind'] == 'aglit-public-anthropic-windows-provenance-v1' and value['platform'] == 'win')
    closed(value['sourceLock'], ('sourceCommit', 'sha256'))
    require(re.fullmatch('[a-f0-9]{40}', value['sourceLock']['sourceCommit']) and
            re.fullmatch('[a-f0-9]{64}', value['sourceLock']['sha256']))
    version = '2.1.332'
    wrapper, binary = '@anthropic-ai/claude-code', '@anthropic-ai/claude-code-win32-x64'
    require(type(value['sources']) is list and len(value['sources']) == 2)
    # The scanner supplies this exact release's admitted source lock. A sparse
    # independent publisher must not substitute its tooling checkout's lock.
    lock_bytes = SOURCE_LOCK_BYTES
    require(type(lock_bytes) is bytes and 0 < len(lock_bytes) <= 4 * 1024**2)
    lock_text = lock_bytes.decode('utf-8')
    sources = {}
    for source in value['sources']:
        require(type(source) is dict and source.get('package') in (wrapper, binary))
        name = source['package']
        keys = {'package', 'version', 'url', 'tarballBytes', 'tarballSha256', 'integrity', 'packageJsonSha256'}
        if name == wrapper:
            keys.add('installScriptSha256')
        closed(source, keys)
        require(name not in sources and source['version'] == version and
                source['url'] == 'https://registry.npmjs.org/' + name + '/-/' + name.split('/')[1] + '-' + version + '.tgz' and
                type(source['tarballBytes']) is int and 0 < source['tarballBytes'] <= 256 * 1024**2)
        for key in ('tarballSha256', 'packageJsonSha256', *(['installScriptSha256'] if name == wrapper else [])):
            require(type(source[key]) is str and re.fullmatch('[a-f0-9]{64}', source[key]))
        sri = source['integrity']
        require(type(sri) is str and sri.startswith('sha512-'))
        try:
            decoded = base64.b64decode(sri[7:], validate=True)
        except (ValueError, TypeError):
            require(False)
        require(len(decoded) == 64 and base64.b64encode(decoded).decode() == sri[7:])
        pattern = r"^  '" + re.escape(name + '@' + version) + r"':\n    resolution: \{integrity: ([^\n]+)\}\n"
        require(re.findall(pattern, lock_text, re.M) == [sri])
        sources[name] = source
    require(set(sources) == {wrapper, binary})
    closed(value['wrapper'], ('package', 'bin', 'postinstall', 'optionalDependency', 'version', 'sourcePath'))
    require(value['wrapper'] == {'package': wrapper, 'bin': 'bin/claude.exe', 'postinstall': 'node install.cjs',
                                 'optionalDependency': binary, 'version': version, 'sourcePath': 'package/install.cjs'})
    row = value['file']
    closed(row, ('format', 'sourcePackage', 'sourcePath', 'originalBytes', 'originalSha256', 'paths'))
    names = ['resources/app.asar.unpacked/node_modules/' + wrapper + '/bin/claude.exe',
             'resources/app.asar.unpacked/node_modules/' + binary + '/claude.exe']
    require(row['format'] == 'exact' and row['sourcePackage'] == binary and row['sourcePath'] == 'package/claude.exe' and
            type(row['originalBytes']) is int and 0 < row['originalBytes'] <= 512 * 1024**2 and
            type(row['originalSha256']) is str and re.fullmatch('[a-f0-9]{64}', row['originalSha256']) and row['paths'] == names)
    return {name: row for name in names}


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
    if platform == 'win':
        try:
            windows_runtime = public_windows_runtime.records()
        except public_windows_runtime.ProofUnavailable:
            raise VendorChanged('public-vendor-proof-unavailable') from None
        for name, row in windows_runtime.items():
            require(name not in result and row['format'] == 'exact')
            result[name] = row
        for name, row in anthropic_windows_records().items():
            require(name not in result)
            result[name] = row
    else:
        for vendor in (public_node, cloudflared_macos()):
            for name, row in vendor.records().items():
                require(name not in result)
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
