"""Same-container Windows Electron proof over the publisher's private channel.

No Node lookup/launcher, public-file skip flag, proof path or caller receipt exists.
The complete ASAR/private/unpacked checks must finish before Container.verify.
"""
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import struct
import tempfile

_spec = importlib.util.spec_from_file_location('owned_windows_electron_sources', Path(__file__).with_name('public_electron_windows_sources.py'))
sources = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(sources)


def closed(value, keys):
    return type(value) is dict and set(value) == set(keys)


def unique(pairs):
    value = {}
    for key, item in pairs:
        if key in value:
            raise ValueError('duplicate')
        value[key] = item
    return value


def parse(raw):
    return json.loads(raw, object_pairs_hook=unique)


class Channel:
    def __init__(self, source, need):
        self.need, self.source, self.sequence = need, source, 0
        try:
            self.output = os.fdopen(os.dup(3), 'wb', buffering=0)
            self.input = os.fdopen(os.dup(4), 'rb', buffering=0)
            self.policy = {name: row['const'] for name, row in parse(Path(__file__).with_name('windows-electron-inspection.schema.json').read_bytes())['properties'].items()}
            hello = self.read()
            need(closed(hello, ('kind', 'sourceCommit', 'nonce', 'guardianPid', 'scannerPid')) and
                 hello['kind'] == self.policy['helloKind'] and hello['sourceCommit'] == source and
                 hello['guardianPid'] == os.getppid() and hello['scannerPid'] == os.getpid() and
                 type(hello['nonce']) is str and len(hello['nonce']) == 64 and
                 all(char in '0123456789abcdef' for char in hello['nonce']), 'windows-electron-provenance-unavailable')
            self.nonce = hello['nonce']
        except Exception:
            need(False, 'windows-electron-provenance-unavailable')

    def write_exact(self, body):
        view = memoryview(body)
        while view:
            written = self.output.write(view[:65536])
            self.need(type(written) is int and written > 0, 'windows-electron-provenance-unavailable')
            view = view[written:]

    def read_exact(self, count):
        result = bytearray()
        while len(result) < count:
            part = self.input.read(count - len(result))
            self.need(bool(part), 'windows-electron-provenance-unavailable')
            result.extend(part)
        return bytes(result)

    def read(self):
        size = struct.unpack('<I', self.read_exact(4))[0]
        self.need(0 < size <= 65536, 'windows-electron-provenance-unavailable')
        return parse(self.read_exact(size))

    def prove(self, frames, context, candidate_sha256):
        self.sequence += 1
        self.need(self.sequence <= self.policy['maximumRequests'], 'windows-electron-provenance-unavailable')
        iterator = iter(frames)
        prefix, metadata_bytes = next(iterator), next(iterator)
        metadata = parse(metadata_bytes)
        self.need(prefix == struct.pack('<I', len(metadata_bytes)), 'windows-electron-provenance-unavailable')
        length = 4 + len(metadata_bytes) + sum(metadata[name] for name in ('officialExeBytes', 'candidateBytes', 'asarHeaderBytes', 'sourceLockBytes', 'builderPatchBytes', 'brandingIconBytes'))
        self.need(0 < length <= self.policy['maximumFrameBytes'], 'windows-electron-provenance-unavailable')
        header = json.dumps({'kind': self.policy['requestKind'], 'sequence': self.sequence,
                             'nonce': self.nonce, 'bytes': length}, separators=(',', ':')).encode()
        self.need(0 < len(header) <= self.policy['maximumHeaderBytes'], 'windows-electron-provenance-unavailable')
        self.write_exact(struct.pack('<I', len(header)))
        self.write_exact(header)
        total = 0
        for body in (prefix, metadata_bytes):
            self.write_exact(body)
            total += len(body)
        for body in iterator:
            total += len(body)
            self.need(total <= length, 'windows-electron-provenance-unavailable')
            self.write_exact(body)
        self.need(total == length, 'windows-electron-provenance-unavailable')
        response = self.read()
        self.need(closed(response, ('kind', 'sequence', 'nonce', 'proof')) and
                  response['kind'] == self.policy['responseKind'] and response['sequence'] == self.sequence and
                  response['nonce'] == self.nonce, 'windows-electron-provenance-unavailable')
        expected = dict(context, candidateSha256=candidate_sha256)
        proof = response['proof']
        self.need(closed(proof, expected) and all(type(proof[key]) is type(value) and proof[key] == value for key, value in expected.items()), 'windows-electron-provenance-unavailable')


class Container:
    def __init__(self, scanner):
        self.scanner = scanner
        self.candidate, self.asar = None, None

    def capture(self, stream, length):
        s = self.scanner
        s['need'](self.candidate is None and sources.packet()['electron']['memberBytes'] <= length <= sources.packet()['branding']['maximumCandidateBytes'], 'windows-electron-provenance-unavailable')
        saved = tempfile.TemporaryFile()
        class Recorded:
            def read(self, size):
                body = stream.read(size)
                saved.write(body)
                return body
        try:
            digest = s['scan_stream'](Recorded(), length, public_prefix=length)
            saved.flush()
            self.candidate = (saved, length, digest)
            return digest
        except Exception:
            saved.close()
            raise

    def observe_asar(self, name, stream, length, digest):
        if name != 'resources/app.asar':
            return
        self.scanner['need'](self.asar is None, 'windows-electron-provenance-unavailable')
        old = stream.tell()
        try:
            stream.seek(0)
            prefix = stream.read(16)
            header_size = struct.unpack('<IIII', prefix)[1]
            self.scanner['need'](8 <= header_size <= sources.MAX_HEADER, 'windows-electron-provenance-unavailable')
            rest = stream.read(header_size - 8)
            self.scanner['need'](len(rest) == header_size - 8, 'windows-electron-provenance-unavailable')
            retained = prefix + rest
            sources.sibling_header(io.BytesIO(retained), length)
            self.asar = (retained, length, digest)
        finally:
            stream.seek(old)

    def verify(self):
        if self.candidate is None:
            return
        s = self.scanner
        s['need'](self.asar is not None, 'windows-electron-provenance-unavailable')
        candidate, length, digest = self.candidate
        retained, asar_length, _asar_digest = self.asar
        before = os.fstat(candidate.fileno())
        frames, context = sources.prepare_request(candidate, length, io.BytesIO(retained), asar_length,
                                                  s['SOURCE_COMMIT'], s['SOURCE_LOCK_BYTES'], s['SOURCE_PATCH_BYTES'], s['WINDOWS_ICON_SOURCE_BLOB'],
                                                  s['DESKTOP_ENVIRONMENT']['productName'] if s.get('DESKTOP_ENVIRONMENT') else None)
        if s['WINDOWS_ELECTRON_CHANNEL'] is None:
            s['WINDOWS_ELECTRON_CHANNEL'] = Channel(s['SOURCE_COMMIT'], s['need'])
        s['WINDOWS_ELECTRON_CHANNEL'].prove(frames, context, digest)
        after = os.fstat(candidate.fileno())
        s['need']((before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns, before.st_ctime_ns) ==
               (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns), 'windows-electron-provenance-unavailable')

    def close(self):
        if self.candidate is not None:
            self.candidate[0].close()
