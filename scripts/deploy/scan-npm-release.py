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
    'package.json', 'README.md', 'bin/aglit.cjs', 'bin/aglit-mini-computer.cjs', 'src/mini-computer-installation.cjs', 'src/application-updates.cjs', 'src/browser-setup.cjs', 'src/control.cjs',
    'src/command-groups.cjs', 'src/setup-account.cjs', 'src/setup-readiness.cjs', 'src/ssh.cjs', 'src/ssh-proxy.cjs', 'src/environment.cjs', 'src/staging-directory.cjs', 'src/extract.cjs', 'src/installation.cjs', 'src/launcher.cjs', 'src/model-connections.cjs', 'src/mac-audio.cjs', 'src/runtime-download.cjs', 'src/ui.cjs',
    'src/update-worker.cjs', 'src/updates.cjs')}
# Public company publisher predicate in the recovered, checked 0.1.4 wrapper.
# This grants only its exact email span, never an email/domain-wide exemption.
PUBLIC_UPDATER_SHA256 = {
    # Selected staging/environment-aware updater; exact publisher predicate unchanged.
    '139634fd7f8e5a542a8e7d455dd07089cd36f8182d83aae544c05282ec6a54d9',
    '669511863422681425ab9360d63b8e9c2d3f9213f0455bc637c79892d6f68f9a',
    'c4ee3dcb139f1c65232aaa6bbfaf168f6d79f31dc2f07955b4e09b1efdb188bd',
    '495d7eb37f6de6a53f60a58ff91a62209de2f6ab1997b55d08776d4c9a49c8fb',
    'd40ab74c055dcaca490737f2f789e6e7708eea91fae18239861c551ff0107c64',
    '18ac64b10652858a3cc06ef4a23aace828b77600edcc499d63e2de95cf0a78d0',
    '26763e130f51c0d83c70b72f3f9f958ce3a06170ad2c98a3a3fd0e33e3682130',
    '747e1fdfb2d8155d39588f357a0465d30921ca16a1a49abdf9356831d39bfec5',
    '16b405376ed4547a7546a24a7d552ca00c7aea2a93c375b49170f5d7beb2ca2c',
    'e9d5d985c45b8927bdddc7ee6021c7498ce8b6a7c6fd0bfaecde0817bb36c51c',
    'e269d752b519a0c36800a5da55b319df45758e3b8b84157692cf1339f6d09043',
    '1b963ac3e19029270dba8361f58a7984e0f9c936d3ac494e91a8329b72ce80ce',
    'b34bda7309d7a9b598c373e5795ffa1d377f0d2a01ddfabc57f96e4945b081a2',
    '3bad399604970ac8cab303828a160721873f7f10fbd2de8a5fdc06a6d426ef4e',
    '7811576e668fd192a1a38493edb6422446102cbc51309efaedc2edaacfa8a5af',
}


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
        opened = os.fstat(held.fileno())
        object_identity = lambda value: (value.st_dev, value.st_ino, value.st_size,
                                         value.st_mtime_ns, value.st_nlink)
        scanner.need(stat.S_ISREG(opened.st_mode)
                     and object_identity(opened) == object_identity(before), 'npm-archive-changed')
        data = held.read(2 * 1024**2 + 1)
        # Python 3.14 on Windows reports distinct lstat/fstat ctime projections.
        # Keep each complete API observation exact instead of equating projections.
        scanner.need(len(data) == before.st_size
                     and identity(os.fstat(held.fileno())) == identity(opened)
                     and identity(file.lstat()) == identity(before), 'npm-archive-changed')
    decoder = zlib.decompressobj(31)
    raw = decoder.decompress(data, 2 * 1024**2 + 1)
    scanner.need(decoder.eof and not decoder.unused_data and not decoder.unconsumed_tail
                 and 0 < len(raw) <= 2 * 1024**2 and len(raw) % 512 == 0, 'npm-gzip-envelope')
    # Scan framing, headers, owner fields, padding and payload together. Logical
    # member inspection alone would omit private data in archive metadata.
    scanner.scan_stream(io.BytesIO(data[:10]), 10)
    scanner.need(data[:4] == b'\x1f\x8b\x08\x00', 'npm-gzip-metadata')
    public_ranges = []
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
            if member.name == 'package/src/updates.cjs':
                publisher = b'developers@aglit.ai'
                predicate = b"value._npmUser?.email === 'developers@aglit.ai'"
                scanner.need(hashlib.sha256(content).hexdigest() in PUBLIC_UPDATER_SHA256
                             and content.count(predicate) == 1 and content.count(publisher) == 1,
                             'npm-public-publisher-source')
                at = member.offset_data + content.index(publisher)
                public_ranges.append((at, at + len(publisher)))
            text = content.decode('utf8', 'strict')
            scanner.need(not any(ord(c) < 32 and c not in '\n\r\t' for c in text),
                         'npm-text-member-required')
        manifest = json.loads(archive.extractfile('package/package.json').read())
        scanner.need(manifest.get('name') == '@aglit-ai/cli'
                     and re.fullmatch(r'\d+\.\d+\.\d+(?:-staging\.[a-f0-9]{12}(?:\.(?:darwin-arm64|win32-x64))?)?', manifest.get('version', ''))
                     and not any(key.startswith('_') for key in manifest)
                     and not any(key in manifest for key in ('scripts', 'author', 'contributors', 'maintainers')),
                     'npm-public-manifest')
        target = re.search(r'-staging\.[a-f0-9]{12}\.(darwin-arm64|win32-x64)$', manifest['version'])
        if target:
            os_name, architecture = target[1].split('-')
            scanner.need(manifest.get('os') == [os_name] and manifest.get('cpu') == [architecture]
                         and type(manifest.get('aglitDesktopRuntimeVersions')) is dict
                         and set(manifest['aglitDesktopRuntimeVersions']) == {target[1]},
                         'npm-staging-platform-binding')
        end = max(m.offset_data + (m.size + 511) // 512 * 512 for m in entries)
        scanner.need(len(raw) - end >= 1024 and not any(raw[end:]), 'npm-tar-trailing-data')
    normalized = raw.decode('utf8', 'replace').casefold().encode('utf8')
    scanner.need(not any(literal in normalized for literal in scanner.PRIVATE_LITERALS), 'private-identity')
    scanner.scan_stream(io.BytesIO(raw), len(raw), public_ranges=public_ranges)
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
