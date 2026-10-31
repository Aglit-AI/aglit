"""One source-pinned public OAuth helper; changed signature bytes remain private."""
from functools import lru_cache
import hashlib
import io
import re
import struct
import tarfile
import time
import urllib.request
from urllib.parse import urlsplit

SOURCE_PATHS = ('packages/host-setup-shared/src/contracts/oauth-proxy-release.cjs',)
CONTRACT_SHA256 = 'bd35e5f05c6d22545914aeb9bb767529c1dffd37afd397f7b3ab3d4748402cbb'
MAC_CONTRACT_SHA256S = {CONTRACT_SHA256, '4732be9ffcaf1bb10725d72b872d3b7cc1e368c4e9d49a1c0c76541274772483'}
WINDOWS_ROOT = 'resources/cli-proxy-api/'
WINDOWS_EXECUTABLE_SHA256 = '42574a2a028058ab0e7473e15b99cbb5e5370a46c70839c830758ee549b7a052'
WINDOWS_LICENSE_SHA256 = '93df585e5fa07ead6d47a3ab2dbdf0255782a39fe830022c0274a70394223cc8'
ARCHIVE_SHA256 = '1febf0f15bef7cc70630496a4f5b145d1faafedf2c8bf0ae4d5648f0972b24be'
EXECUTABLE_SHA256 = '510a1f974a5b409bd9ee016d6f9ebcf6eb0b0f2a562858543d15af0e8deb5275'
LICENSE_SHA256 = '879792e89cf1bdd6a8d446033ec87e30496f97dcafc4656dc53f641509b346a6'
PREFIX_SHA256 = '0a719448c5a367ccd1be358e59a922c38906a09d407aea035214fb40ad2beb94'
PREFIX_BYTES = 65257568
ORIGINAL_BYTES = 65767538
# Apple's CodeSigner reserves this CMS estimate before producing the timestamped
# signature (Security/OSX/libsecurity_codesigning/lib/CodeSigner.cpp).
CMS_RESERVED_BYTES = 18000
ROOT = 'Contents/Resources/cli-proxy-api/'
URL = 'https://github.com/router-for-me/CLIProxyAPI/releases/download/v8.0.39/CLIProxyAPI_8.0.39_darwin_aarch64.tar.gz'


class ProofUnavailable(Exception):
    pass


def need(value):
    if not value:
        raise ProofUnavailable('public-oauth-proxy-proof-unavailable')


def logical(name):
    return name.removeprefix('Aglit AI.app/') if isinstance(name, str) else None


def applies(name, platform):
    return (platform == 'mac' and logical(name) in (ROOT + 'cli-proxy-api', ROOT + 'LICENSE')) or (platform == 'win' and name in (WINDOWS_ROOT + 'cli-proxy-api.exe', WINDOWS_ROOT + 'LICENSE'))


class PublicRedirect(urllib.request.HTTPRedirectHandler):
    def __init__(self, deadline):
        self.deadline, self.count = deadline, 0

    def redirect_request(self, request, response, code, message, headers, url):
        self.count += 1
        parsed = urlsplit(url)
        need(self.count <= 5 and time.monotonic() < self.deadline and
             parsed.scheme == 'https' and parsed.hostname in
             {'github.com', 'release-assets.githubusercontent.com'} and
             not any((parsed.username, parsed.password, parsed.fragment)))
        return super().redirect_request(request, response, code, message, headers, url)


@lru_cache(maxsize=1)
def original_signature():
    # This independent public source proves retained vendor signature padding.
    # No account material, app execution or repository credentials are involved.
    deadline = time.monotonic() + 180
    request = urllib.request.Request(URL, headers={'User-Agent': 'aglit-release-oauth-inspector'})
    chunks, size = [], 0
    with urllib.request.build_opener(PublicRedirect(deadline)).open(request, timeout=30) as response:
        while chunk := response.read(1024 * 1024):
            size += len(chunk)
            need(size <= 128 * 1024**2 and time.monotonic() < deadline)
            chunks.append(chunk)
    archive = b''.join(chunks)
    need(hashlib.sha256(archive).hexdigest() == ARCHIVE_SHA256)
    result, seen = None, set()
    with tarfile.open(fileobj=io.BytesIO(archive), mode='r|gz') as entries:
        for index, entry in enumerate(entries):
            need(index < 32 and time.monotonic() < deadline)
            if entry.name not in ('cli-proxy-api', 'LICENSE'):
                continue
            need(entry.name not in seen and entry.isfile())
            seen.add(entry.name)
            maximum = ORIGINAL_BYTES if entry.name == 'cli-proxy-api' else 65536
            need(0 < entry.size <= maximum)
            stream = entries.extractfile(entry)
            need(stream is not None)
            body = stream.read(maximum + 1)
            expected = EXECUTABLE_SHA256 if entry.name == 'cli-proxy-api' else LICENSE_SHA256
            need(len(body) == entry.size and hashlib.sha256(body).hexdigest() == expected)
            if entry.name == 'cli-proxy-api':
                need(len(body) == ORIGINAL_BYTES)
                result = body[PREFIX_BYTES:]
    need(seen == {'cli-proxy-api', 'LICENSE'} and result is not None)
    return result


def admitted_prefix(name, body, source, source_blobs, platform):
    need(applies(name, platform) and type(body) is bytes and
         isinstance(source, str) and re.fullmatch('[a-f0-9]{40}', source) and
         type(source_blobs) is dict and type(source_blobs.get(SOURCE_PATHS[0])) is bytes and
         hashlib.sha256(source_blobs[SOURCE_PATHS[0]]).hexdigest() in (MAC_CONTRACT_SHA256S if platform == 'mac' else {CONTRACT_SHA256}))
    if platform == 'win':
        executable = name == WINDOWS_ROOT + 'cli-proxy-api.exe'
        need(len(body) == (73961472 if executable else 1137) and hashlib.sha256(body).hexdigest() == (WINDOWS_EXECUTABLE_SHA256 if executable else WINDOWS_LICENSE_SHA256))
        return len(body)
    if logical(name) == ROOT + 'LICENSE':
        need(0 < len(body) <= 65536 and hashlib.sha256(body).hexdigest() == LICENSE_SHA256)
        return len(body)
    need(PREFIX_BYTES + 12 <= len(body) <= PREFIX_BYTES + 16 * 1024**2)
    if len(body) == ORIGINAL_BYTES and hashlib.sha256(body).hexdigest() == EXECUTABLE_SHA256:
        return len(body)
    # Signing metadata changes the allocation; the public program prefix does not.
    need(struct.unpack_from('<IIII', body) == (0xfeedfacf, 0x100000c, 0, 2))
    count, length = struct.unpack_from('<II', body, 16)
    need(0 < count <= 128 and 0 < length <= 1024**2 and 32 + length < PREFIX_BYTES)
    normalized = bytearray(body[:32 + length])
    cursor, signature, linkedit = 32, None, None
    for _ in range(count):
        need(cursor + 8 <= len(normalized))
        command, size = struct.unpack_from('<II', body, cursor)
        need(size >= 8 and size % 8 == 0 and cursor + size <= len(normalized))
        if command == 0x1d:
            need(signature is None and size == 16)
            signature = struct.unpack_from('<II', body, cursor + 8)
            struct.pack_into('<I', normalized, cursor + 12, 0)
        if command == 0x19 and body[cursor + 8:cursor + 24] == b'__LINKEDIT' + b'\0' * 6:
            need(linkedit is None and size == 72)
            linkedit = struct.unpack_from('<QQQQ', body, cursor + 24)
            struct.pack_into('<Q', normalized, cursor + 32, 0)
            struct.pack_into('<Q', normalized, cursor + 48, 0)
        cursor += size
    need(cursor == len(normalized) and signature is not None and linkedit is not None)
    offset, signature_bytes = signature
    vm_address, vm_bytes, file_offset, file_bytes = linkedit
    need(offset == PREFIX_BYTES and offset + signature_bytes == len(body) and
         12 <= signature_bytes <= 16 * 1024**2 and
         vm_address == 4393959424 and file_offset == 65142784 and
         file_bytes == len(body) - file_offset and
         vm_bytes in {((file_bytes + page - 1) // page) * page for page in (4096, 16384)})
    digest = hashlib.sha256(normalized)
    digest.update(body[len(normalized):offset])
    need(digest.hexdigest() == PREFIX_SHA256)
    blob = body[offset:]
    magic, used, slots = struct.unpack_from('>III', blob)
    need(magic == 0xfade0cc0 and 0 < slots <= 64 and 12 + slots * 8 <= used <= len(blob))
    ranges, identifiers, cms = [], set(), None
    for index in range(slots):
        identifier, start = struct.unpack_from('>II', blob, 12 + index * 8)
        need(identifier not in identifiers and 12 + slots * 8 <= start and start + 8 <= used)
        identifiers.add(identifier)
        magic, size = struct.unpack_from('>II', blob, start)
        need(magic in {0xfade0c00, 0xfade0c01, 0xfade0c02, 0xfade0b01, 0xfade7171, 0xfade7172} and
             size >= 8 and start + size <= used and
             not any(start < end and begin < start + size for begin, end in ranges))
        if identifier == 65536:
            need(magic == 0xfade0b01 and size <= CMS_RESERVED_BYTES)
            cms = (start, size)
        ranges.append((start, start + size))
    end = 12 + slots * 8
    for begin, finish in sorted(ranges):
        # CodeSign packs its component blobs densely, ending with the CMS slot.
        need(begin == end)
        end = finish
    need(end == used and cms is not None and sum(cms) == used)
    # Derive codesign_allocate's 16-byte allocation from the actual non-CMS
    # components and the canonical CMS reserve, never from an observed file size.
    need(len(blob) == (cms[0] + CMS_RESERVED_BYTES + 15) // 16 * 16)
    if any(blob[used:]):
        original = original_signature()
        padding = original[used:len(blob)]
        padding += bytes(len(blob) - used - len(padding))
        need(blob[used:] == padding)
    return offset
