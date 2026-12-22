"""Bounded public inputs/framing for the fixed Windows Electron byte proof.

This module never launches an interpreter, accepts proof JSON as authority,
executes a payload, or writes an executable. Its caller must own/admit the native
proof runtime and join these streams to the SAME closed archive/ASAR inventory.
"""
import base64
from functools import lru_cache
import hashlib
import io
import json
from pathlib import Path
import re
import stat
import struct
import tarfile
import tempfile
import time
import urllib.request
from urllib.parse import urlsplit
import zipfile

PACKET_SHA256 = 'de4f30d7be3be1a3c0e5e8542fbc92bcfeda55c0827db3bfffcab91e136f2923'
MAX_HEADER = 32 * 1024**2
MAX_LOCK = 4 * 1024**2


class ElectronProofUnavailable(Exception):
    pass


def _need(value):
    if not value:
        raise ElectronProofUnavailable('windows-electron-provenance-unavailable')


def _unique(pairs):
    value = {}
    for key, item in pairs:
        _need(key not in value)
        value[key] = item
    return value


def _invalid_constant(_value):
    _need(False)


def _json(raw):
    try:
        return json.loads(raw, object_pairs_hook=_unique, parse_constant=_invalid_constant)
    except (ValueError, UnicodeError, RecursionError):
        raise ElectronProofUnavailable('windows-electron-provenance-unavailable') from None


@lru_cache(maxsize=1)
def packet():
    raw = Path(__file__).with_name('public-electron-windows-provenance.json').read_bytes()
    _need(0 < len(raw) <= 65536 and hashlib.sha256(raw).hexdigest() == PACKET_SHA256)
    value = _json(raw)
    _need(value['version'] == 2 and value['kind'] == 'aglit-public-windows-electron-transform-sources-v2' and
          len(value['modules']) == 58 and len(value['packages']) == 3)
    return value


class _PublicRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, file, code, message, headers, newurl):
        parsed = urlsplit(newurl)
        origin = urlsplit(request.full_url).hostname
        allowed = {'registry.npmjs.org'} if origin == 'registry.npmjs.org' else {
            'github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'}
        _need(parsed.scheme == 'https' and parsed.hostname in allowed and
              not parsed.username and not parsed.password and not parsed.fragment)
        return super().redirect_request(request, file, code, message, headers, newurl)


def _download(source, output, deadline):
    parsed = urlsplit(source['url'])
    _need(parsed.scheme == 'https' and parsed.hostname in {'github.com', 'registry.npmjs.org'} and
          not any((parsed.username, parsed.password, parsed.query, parsed.fragment)))
    expected = source.get('tarballBytes', source.get('archiveBytes'))
    expected_sha = source.get('tarballSha256', source.get('archiveSha256'))
    _need(type(expected) is int and 0 < expected <= 160 * 1024**2)
    digest, sri, total = hashlib.sha256(), hashlib.sha512(), 0
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _PublicRedirect())
    request = urllib.request.Request(source['url'], headers={'User-Agent': 'aglit-public-electron-byte-proof'})
    _need(time.monotonic() < deadline)
    with opener.open(request, timeout=min(30, max(1, deadline - time.monotonic()))) as response:
        while chunk := response.read(1024 * 1024):
            total += len(chunk)
            _need(total <= expected and time.monotonic() < deadline)
            digest.update(chunk)
            sri.update(chunk)
            output.write(chunk)
    _need(total == expected and digest.hexdigest() == expected_sha)
    if 'integrity' in source:
        _need('sha512-' + base64.b64encode(sri.digest()).decode('ascii') == source['integrity'])
    output.seek(0)


@lru_cache(maxsize=1)
def public_inputs():
    """Fetch each fixed immutable public source once; retain only memory bytes.

    The compressed official Electron ZIP is held in a temporary PUBLIC-source
    spool. The extracted executable is kept in memory and is never written/run.
    """
    try:
        value, deadline, sources = packet(), time.monotonic() + 180, {}
        for package in value['packages']:
            archive = io.BytesIO()
            _download(package, archive, deadline)
            expected = {row['id'].split('/', 1)[1]: row for row in value['modules']
                        if row['id'].startswith(package['package'] + '/')}
            seen = set()
            with tarfile.open(fileobj=archive, mode='r:gz') as tar:
                members = tar.getmembers()
                _need(len(members) <= 2048 and len({row.name for row in members}) == len(members))
                for member in members:
                    if not member.name.startswith('package/'):
                        continue
                    relative = member.name[len('package/'):]
                    row = expected.get(relative)
                    if row is None:
                        continue
                    _need(member.isfile() and member.size == row['bytes'] and 0 < member.size <= 2 * 1024**2)
                    body = tar.extractfile(member).read(row['bytes'] + 1)
                    _need(len(body) == row['bytes'] and hashlib.sha256(body).hexdigest() == row['sha256'] and
                          relative not in seen and time.monotonic() < deadline)
                    seen.add(relative)
                    sources[row['id']] = body
            _need(seen == set(expected))
        electron = value['electron']
        with tempfile.TemporaryFile() as archive:
            _download(electron, archive, deadline)
            with zipfile.ZipFile(archive) as zipped:
                entries = zipped.infolist()
                selected = [row for row in entries if row.filename == electron['member']]
                _need(len(entries) <= 512 and len(selected) == 1 and
                      not selected[0].flag_bits & 1 and selected[0].file_size == electron['memberBytes'])
                digest, total, output = hashlib.sha256(), 0, io.BytesIO()
                with zipped.open(selected[0]) as body:
                    while chunk := body.read(1024 * 1024):
                        total += len(chunk)
                        _need(total <= electron['memberBytes'] and time.monotonic() < deadline)
                        digest.update(chunk)
                        output.write(chunk)
                _need(total == electron['memberBytes'] and digest.hexdigest() == electron['memberSha256'])
                official = output.getvalue()
        return official, sources
    except Exception:
        # Never expose redirect queries, download errors or temporary paths.
        raise ElectronProofUnavailable('windows-electron-public-source-unavailable') from None


def _identity(value):
    return (value.st_dev, value.st_ino, value.st_size, value.st_mtime_ns,
            value.st_nlink, getattr(value, 'st_birthtime_ns', None))


def _signature(value):
    return _identity(value) + (value.st_ctime_ns, value.st_mode, getattr(value, 'st_file_attributes', None))


def _source_bytes(path, maximum):
    before = path.lstat()
    _need(path.resolve() == path and stat.S_ISREG(before.st_mode) and before.st_nlink == 1 and
          not getattr(before, 'st_file_attributes', 0) & 0x400 and 0 < before.st_size <= maximum)
    with path.open('rb') as stream:
        import os
        held = os.fstat(stream.fileno())
        _need(_identity(before) == _identity(held))
        body = stream.read(maximum + 1)
        _need(len(body) == before.st_size and _signature(before) == _signature(path.lstat()) and
              _signature(held) == _signature(os.fstat(stream.fileno())))
    return body


def sibling_header(stream, length):
    """Read only the same retained ASAR header; full closed coverage stays required."""
    _need(type(length) is int and length >= 16)
    old = stream.tell()
    try:
        stream.seek(0)
        prefix = stream.read(16)
        _need(len(prefix) == 16)
        size_length, header_size, payload_size, json_size = struct.unpack('<IIII', prefix)
        aligned = (json_size + 3) // 4 * 4
        _need(size_length == 4 and 8 <= header_size <= MAX_HEADER and payload_size == 4 + aligned and
              header_size == 4 + payload_size and 0 < json_size <= header_size - 8 and 8 + header_size <= length)
        raw, padding = stream.read(json_size), stream.read(aligned - json_size)
        _need(len(raw) == json_size and padding == bytes(aligned - json_size))
        value = _json(raw)
        _need(type(value) is dict and set(value) == {'files'} and type(value['files']) is dict)
        return raw
    finally:
        stream.seek(old)


def _prepare_request(candidate, length, sibling_asar, asar_length, source_commit, source_lock, builder_patch, branding_icon, expected_product_name=None):
    """Return (bounded binary frame iterator, context) for an ADMITTED Node runtime.

    Caller must supply the actual same-archive sibling ASAR and independently
    verify all its normal privacy/closed inventory and unpacked mappings. Keep
    candidate's existing digest, archive budget and source binding. Do not accept
    proof JSON from a path, caller, env variable or previous process occurrence.
    """
    _need(type(source_commit) is str and re.fullmatch('[a-f0-9]{40}', source_commit) and
          type(length) is int and packet()['electron']['memberBytes'] <= length <= packet()['branding']['maximumCandidateBytes'])
    raw = sibling_header(sibling_asar, asar_length)
    _need(type(source_lock) is bytes and 0 < len(source_lock) <= MAX_LOCK and
          type(builder_patch) is bytes and len(builder_patch) == packet()['builderPatch']['bytes'] and
          hashlib.sha256(builder_patch).hexdigest() == packet()['builderPatch']['sha256'])
    channels = {None: 'production', 'Aglit Computer Use (Dev)': 'dev', 'Aglit Computer Use (Staging)': 'staging'}
    _need(expected_product_name in channels and type(branding_icon) is bytes)
    branding = packet()['branding']
    pins = (branding['channelIcons'][channels[expected_product_name]],
            {'bytes': branding['iconBytes'], 'sha256': branding['iconSha256']})
    _need(any(len(branding_icon) == pin['bytes'] and hashlib.sha256(branding_icon).hexdigest() == pin['sha256']
              for pin in pins))
    lock, patch = source_lock, builder_patch
    official, modules = public_inputs()
    metadata = {'version': 2, 'sourceCommit': source_commit, 'candidateBytes': length,
                'officialExeBytes': len(official), 'asarHeaderBytes': len(raw), 'sourceLockBytes': len(lock),
                'builderPatchBytes': len(patch), 'brandingIconBytes': len(branding_icon),
                'moduleSources': {key: base64.b64encode(body).decode('ascii') for key, body in modules.items()}}
    _need(expected_product_name is None or expected_product_name in ('Aglit Computer Use (Dev)', 'Aglit Computer Use (Staging)'))
    if expected_product_name is not None:
        metadata['expectedProductName'] = expected_product_name
    encoded = json.dumps(metadata, separators=(',', ':'), ensure_ascii=True).encode('utf-8')
    _need(0 < len(encoded) <= 1024**2)
    closure = [[row['id'], row['bytes'], row['sha256']] for row in packet()['modules']]
    closure_sha = hashlib.sha256(json.dumps(closure, separators=(',', ':'), ensure_ascii=True).encode('ascii')).hexdigest()
    context = {'version': 2, 'kind': 'aglit-public-windows-electron-byte-proof-v2',
               'sourceCommit': source_commit, 'candidateBytes': length, 'asarHeaderBytes': len(raw),
               'asarHeaderSha256': hashlib.sha256(raw).hexdigest(), 'sourceLockSha256': hashlib.sha256(lock).hexdigest(),
               'builderPatchSha256': hashlib.sha256(patch).hexdigest(), 'brandingIconSha256': hashlib.sha256(branding_icon).hexdigest(), 'sourcePacketSha256': PACKET_SHA256,
               'officialMemberSha256': packet()['electron']['memberSha256'],
               'officialArchiveSha256': packet()['electron']['archiveSha256'], 'moduleClosureSha256': closure_sha}

    if expected_product_name is not None:
        context['expectedProductName'] = expected_product_name

    def frames():
        old = None
        try:
            old = candidate.tell()
            candidate.seek(0)
            yield struct.pack('<I', len(encoded))
            yield encoded
            yield official
            total = 0
            while chunk := candidate.read(1024 * 1024):
                total += len(chunk)
                _need(total <= length)
                yield chunk
            _need(total == length)
            yield raw
            yield lock
            yield patch
            yield branding_icon
        except Exception:
            raise ElectronProofUnavailable('windows-electron-provenance-unavailable') from None
        finally:
            try:
                if old is not None:
                    candidate.seek(old)
            except Exception:
                raise ElectronProofUnavailable('windows-electron-provenance-unavailable') from None

    return frames(), context


def prepare_request(candidate, length, sibling_asar, asar_length, source_commit, source_lock, builder_patch, branding_icon, expected_product_name=None):
    """Prepare fixed proof inputs; all public failure details remain metadata-free."""
    try:
        return _prepare_request(candidate, length, sibling_asar, asar_length, source_commit, source_lock, builder_patch, branding_icon, expected_product_name)
    except Exception:
        raise ElectronProofUnavailable('windows-electron-provenance-unavailable') from None
