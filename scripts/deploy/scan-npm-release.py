#!/usr/bin/env python3
"""Inspect the complete, closed CLI tarball without extracting or executing it."""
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
spec = importlib.util.spec_from_file_location('npm_release_privacy', Path(__file__).with_name('scan-github-release.py'))
scanner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(scanner)
MEMBERS = {'package/' + name for name in (
    'package.json', 'README.md', 'bin/aglit.cjs', 'src/control.cjs',
    'src/extract.cjs', 'src/installation.cjs', 'src/ui.cjs')}


def identity(value):
    return (value.st_dev, value.st_ino, value.st_size, value.st_mtime_ns,
            value.st_ctime_ns, value.st_mode, value.st_nlink, value.st_uid, value.st_gid)


def main():
    scanner.need(len(sys.argv) == 2, 'arguments')
    policy = sys.stdin.buffer.read(65537)
    scanner.need(0 < len(policy) <= 65536, 'privacy-policy-required')
    scanner.configure_privacy(json.loads(policy))
    file = Path(sys.argv[1])
    before = file.lstat()
    scanner.need(stat.S_ISREG(before.st_mode) and not file.is_symlink() and before.st_nlink == 1
                 and 0 < before.st_size <= 2 * 1024**2, 'npm-archive')
    with file.open('rb') as held:
        scanner.need(identity(os.fstat(held.fileno())) == identity(before), 'npm-archive-changed')
        data = held.read(2 * 1024**2 + 1)
        scanner.need(len(data) == before.st_size
                     and identity(os.fstat(held.fileno())) == identity(before), 'npm-archive-changed')
    decoder = zlib.decompressobj(31)
    raw = decoder.decompress(data, 2 * 1024**2 + 1)
    scanner.need(decoder.eof and not decoder.unused_data and not decoder.unconsumed_tail
                 and 0 < len(raw) <= 2 * 1024**2 and len(raw) % 512 == 0, 'npm-gzip-envelope')
    # Scan framing, headers, owner fields, padding and payload together. Logical
    # member inspection alone would omit private data in archive metadata.
    scanner.scan_stream(io.BytesIO(data[:10]), 10)
    scanner.scan_stream(io.BytesIO(raw), len(raw))
    scanner.need(data[:4] == b'\x1f\x8b\x08\x00', 'npm-gzip-metadata')
    with tarfile.open(fileobj=io.BytesIO(raw), mode='r:') as archive:
        entries = archive.getmembers()
        scanner.need(len(entries) == len(MEMBERS) and {m.name for m in entries} == MEMBERS,
                     'npm-member-inventory')
        for member in entries:
            scanner.need(member.isfile() and not member.pax_headers and not member.linkname
                         and member.uname in ('', 'root') and member.gname in ('', 'root')
                         and member.uid == 0 and member.gid == 0 and 0 < member.size <= 1024**2,
                         'npm-member-metadata')
            scanner.public_path(member.name)
            content = archive.extractfile(member).read()
            text = content.decode('utf8', 'strict')
            scanner.need(not any(ord(c) < 32 and c not in '\n\r\t' for c in text),
                         'npm-text-member-required')
        manifest = json.loads(archive.extractfile('package/package.json').read())
        scanner.need(manifest.get('name') == '@aglit-ai/cli'
                     and re.fullmatch(r'\d+\.\d+\.\d+', manifest.get('version', ''))
                     and not any(key.startswith('_') for key in manifest)
                     and not any(key in manifest for key in ('scripts', 'author', 'contributors', 'maintainers')),
                     'npm-public-manifest')
        end = max(m.offset_data + (m.size + 511) // 512 * 512 for m in entries)
        scanner.need(len(raw) - end >= 1024 and not any(raw[end:]), 'npm-tar-trailing-data')
    scanner.need(identity(file.lstat()) == identity(before), 'npm-archive-changed')
    print(json.dumps({'kind': 'aglit-npm-release-privacy-v1', 'name': manifest['name'],
                      'version': manifest['version'], 'sha256': hashlib.sha256(data).hexdigest(),
                      'integrity': 'sha512-' + base64.b64encode(hashlib.sha512(data).digest()).decode(),
                      'members': sorted(MEMBERS)}, separators=(',', ':')))


if __name__ == '__main__':
    try:
        main()
    except scanner.Rejected as error:
        print('npm release privacy rejected: ' + str(error), file=sys.stderr)
        sys.exit(1)
    except Exception:
        print('npm release privacy rejected: inspection-incomplete', file=sys.stderr)
        sys.exit(1)
