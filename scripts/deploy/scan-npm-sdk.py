#!/usr/bin/env python3
"""Inspect every byte and exact member of the public, standalone SDK tarball.

SDK source includes public API examples, company license contacts, and key-format
code. Its policy rejects actual credentials, private paths/networks and every
configured private identity; a public source email is not itself a credential.
"""
import base64
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import stat
import sys
import tarfile
import zlib

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('sdk_privacy', Path(__file__).with_name('scan-github-release.py'))
scanner = importlib.util.module_from_spec(spec); spec.loader.exec_module(scanner)
MEMBERS = {'package/' + name for name in (
    'package.json', 'README.md', 'LICENSE', 'NOTICE', 'browser.js', 'browser.d.ts', 'site-worker.js',
    'dist/index.js', 'dist/index.d.ts', 'dist/browser.js', 'dist/browser.d.ts',
    'dist/schema/api.openapi.yaml', 'dist/schema/tools-api.openapi.yaml')}
VIRTUAL_PREVIEW_EXAMPLE = b'aglit-workspace://preview/home/mobile/<project>/index.html'
RULES = (
    ('credential', rb'\bnpm_[A-Za-z0-9]{36,}\b|\bgh[pousr]_[A-Za-z0-9]{30,}\b|\bgithub_pat_[A-Za-z0-9_]{40,}\b|\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b|\bAKIA[A-Z0-9]{16}\b'),
    ('private-key', rb'-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----\s+[A-Za-z0-9+/=\r\n]{64,}'),
    ('private-profile', rb'(?:/Users/|/home/|[A-Za-z]:\\Users\\)[A-Za-z0-9._-]+'),
    ('private-network', rb'\b[a-zA-Z0-9.-]+\.ts\.net\b'),
    ('credential-url', rb'https?://[^\s\x00/"\']{1,128}:[^\s\x00/"\']{1,128}@'),
)


def stamp(value):
    return (value.st_dev, value.st_ino, value.st_size, value.st_mtime_ns,
            value.st_ctime_ns, value.st_mode, value.st_nlink, value.st_uid, value.st_gid)


def main():
    scanner.need(len(sys.argv) == 2, 'sdk-arguments')
    scanner.configure_privacy(json.loads(sys.stdin.buffer.read(65537)))
    file = Path(sys.argv[1]); before = file.lstat()
    scanner.need(stat.S_ISREG(before.st_mode) and not file.is_symlink() and before.st_nlink == 1
                 and 0 < before.st_size <= 32 * 1024**2, 'sdk-archive')
    with file.open('rb') as held:
        opened = os.fstat(held.fileno())
        identity = lambda value: (value.st_dev, value.st_ino, value.st_size, value.st_mtime_ns, value.st_nlink)
        scanner.need(stat.S_ISREG(opened.st_mode) and identity(opened) == identity(before), 'sdk-archive-changed')
        data = held.read(32 * 1024**2 + 1)
        scanner.need(len(data) == before.st_size and stamp(opened) == stamp(os.fstat(held.fileno()))
                     and stamp(before) == stamp(file.lstat()), 'sdk-archive-changed')
    decoder = zlib.decompressobj(31); raw = decoder.decompress(data, 128 * 1024**2 + 1)
    scanner.need(decoder.eof and not decoder.unused_data and not decoder.unconsumed_tail
                 and 0 < len(raw) <= 128 * 1024**2 and len(raw) % 512 == 0
                 and data[:4] == b'\x1f\x8b\x08\x00', 'sdk-gzip-envelope')
    with tarfile.open(fileobj=io.BytesIO(raw), mode='r:') as archive:
        members = archive.getmembers()
        scanner.need(len(members) == len(MEMBERS) and {item.name for item in members} == MEMBERS, 'sdk-member-inventory')
        for member in members:
            scanner.need(member.isfile() and not member.pax_headers and not member.linkname
                         and member.uid == 0 and member.gid == 0 and member.uname in ('', 'root')
                         and member.gname in ('', 'root') and member.mode == 0o644
                         and 0 < member.size <= 32 * 1024**2, 'sdk-member-metadata')
            scanner.public_path(member.name)
            archive.extractfile(member).read().decode('utf8', 'strict')
        manifest = json.loads(archive.extractfile('package/package.json').read())
        scanner.need(manifest.get('name') == '@aglit-ai/sdk' and re.fullmatch(r'\d+\.\d+\.\d+', manifest.get('version', ''))
                     and not any(key.startswith('_') for key in manifest)
                     and not any(key in manifest for key in ('scripts', 'devDependencies', 'author', 'contributors', 'maintainers'))
                     and manifest.get('dependencies') == {'undici': '7.30.1'}, 'sdk-public-manifest')
        end = max(item.offset_data + (item.size + 511) // 512 * 512 for item in members)
        scanner.need(len(raw) - end >= 1024 and not any(raw[end:]), 'sdk-tar-trailing-data')
    for view in scanner.private_data_views(raw):
        normalized = view.decode('utf8', 'replace').casefold().encode('utf8')
        scanner.need(not any(literal in normalized for literal in scanner.PRIVATE_LITERALS), 'private-identity')
        for category, pattern in RULES:
            inspected = view.replace(VIRTUAL_PREVIEW_EXAMPLE, b' ') if category == 'private-profile' else view
            scanner.need(not re.search(pattern, inspected), category)
    scanner.need(stamp(before) == stamp(file.lstat()), 'sdk-archive-changed')
    print(json.dumps({'kind': 'aglit-sdk-npm-privacy-v1', 'name': manifest['name'], 'version': manifest['version'],
                      'sha256': hashlib.sha256(data).hexdigest(),
                      'integrity': 'sha512-' + base64.b64encode(hashlib.sha512(data).digest()).decode(),
                      'members': sorted(MEMBERS)}, separators=(',', ':')))


if __name__ == '__main__':
    try:
        main()
    except scanner.Rejected as error:
        print('SDK privacy rejected: ' + str(error), file=sys.stderr); sys.exit(1)
    except Exception:
        print('SDK privacy rejected: inspection-incomplete', file=sys.stderr); sys.exit(1)
