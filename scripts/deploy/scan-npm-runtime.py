#!/usr/bin/env python3
"""Inspect a closed runtime package against native-producer-selected bytes.

The caller must establish native/source authority before supplying payload hashes.
This reader grants no signing, publication, or tag-promotion authority.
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
spec = importlib.util.spec_from_file_location('npm_runtime_privacy', Path(__file__).with_name('scan-github-release.py'))
scanner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(scanner)
MAXIMUM = 70 * 1024**2


def stamp(value):
    return (value.st_dev, value.st_ino, value.st_size, value.st_mtime_ns,
            value.st_ctime_ns, value.st_mode, value.st_nlink, value.st_uid, value.st_gid)


def main():
    scanner.need(len(sys.argv) == 2, 'npm-runtime-arguments')
    request = json.loads(sys.stdin.buffer.read(131073))
    scanner.need(type(request) is dict and set(request) == {'kind', 'privacy', 'manifest', 'payloads'}
                 and request['kind'] == 'aglit-npm-runtime-inspection-v1', 'npm-runtime-input')
    scanner.configure_privacy(request['privacy'])
    manifest, payloads = request['manifest'], request['payloads']
    scanner.need(type(manifest) is dict and manifest.get('name') == '@aglit-ai/cli'
                 and re.fullmatch(r'\d+\.\d+\.\d+-runtime\.(darwin-arm64|win32-x64|darwin-x64|linux-arm64|linux-x64)(?:\.environment-(?:dev|staging))?(?:\.staging\.[a-f0-9]{12})?(\.part-\d{2}|\.qualification)?', manifest.get('version', ''))
                 and set(manifest) <= {'name', 'version', 'description', 'license', 'files', 'os', 'cpu', 'dependencies', 'publishConfig', 'aglitRuntimeQualification', 'aglitDesktopEnvironment'},
                 'npm-runtime-manifest')
    target = manifest['version'].split('-runtime.', 1)[1].split('.', 1)[0]
    system, cpu = target.split('-')
    scanner.need(manifest.get('os') == [system] and manifest.get('cpu') == [cpu], 'npm-runtime-platform')
    scanner.need(type(payloads) is list and len(payloads) == 1, 'npm-runtime-payloads')
    payload = payloads[0]
    scanner.need(type(payload) is dict and set(payload) == {'path', 'size', 'sha256'}
                 and payload['path'] in ('runtime/part.bin', 'runtime/desktop-runtime.json', 'runtime/release-inspection.json')
                 and type(payload['size']) is int and 0 < payload['size'] <= 64 * 1024**2
                 and re.fullmatch('[a-f0-9]{64}', payload['sha256']), 'npm-runtime-payload')
    scanner.need(manifest.get('files') == [payload['path']], 'npm-runtime-files')
    file = Path(sys.argv[1]); before = file.lstat()
    scanner.need(stat.S_ISREG(before.st_mode) and not file.is_symlink() and before.st_nlink == 1
                 and 0 < before.st_size <= MAXIMUM, 'npm-runtime-archive')
    with file.open('rb') as held:
        opened = os.fstat(held.fileno())
        identity = lambda value: (value.st_dev, value.st_ino, value.st_size, value.st_mtime_ns, value.st_nlink)
        scanner.need(stat.S_ISREG(opened.st_mode) and identity(opened) == identity(before), 'npm-runtime-changed')
        data = held.read(MAXIMUM + 1)
        scanner.need(len(data) == before.st_size and stamp(opened) == stamp(os.fstat(held.fileno()))
                     and stamp(before) == stamp(file.lstat()), 'npm-runtime-changed')
    decoder = zlib.decompressobj(31); raw = decoder.decompress(data, MAXIMUM + 1)
    scanner.need(decoder.eof and not decoder.unused_data and not decoder.unconsumed_tail
                 and 0 < len(raw) <= MAXIMUM and len(raw) % 512 == 0
                 and data[:4] == b'\x1f\x8b\x08\x00', 'npm-runtime-envelope')
    expected = {'package/package.json', 'package/' + payload['path']}; ranges = []
    with tarfile.open(fileobj=io.BytesIO(raw), mode='r:') as archive:
        members = archive.getmembers()
        scanner.need(len(members) == 2 and {item.name for item in members} == expected, 'npm-runtime-members')
        for member in members:
            scanner.need(member.isfile() and not member.pax_headers and not member.linkname
                         and member.uid == 0 and member.gid == 0 and member.uname in ('', 'root')
                         and member.gname in ('', 'root') and member.mode == 0o644,
                         'npm-runtime-member-metadata')
            scanner.public_path(member.name)
        package_member = archive.getmember('package/package.json')
        package_body = archive.extractfile(package_member).read()
        scanner.need(json.loads(package_body) == manifest, 'npm-runtime-package-binding')
        dependencies = manifest.get('dependencies', {})
        if dependencies:
            match = re.fullmatch(r'(\d+\.\d+\.\d+-runtime\.(darwin-arm64|win32-x64|darwin-x64|linux-arm64|linux-x64)(?:\.environment-(?:dev|staging))?(?:\.staging\.[a-f0-9]{12})?)', manifest['version'])
            scanner.need(match and type(dependencies) is dict and 0 < len(dependencies) <= 32,
                         'npm-runtime-aliases')
            expected_aliases = {
                '@aglit-ai/desktop-runtime-' + match[2] + '-part-' + str(index).zfill(2):
                'npm:@aglit-ai/cli@' + match[1] + '.part-' + str(index).zfill(2)
                for index in range(len(dependencies))
            }
            scanner.need(dependencies == expected_aliases, 'npm-runtime-aliases')
            for alias in expected_aliases.values():
                # Exact public npm specifications only, bound to this descriptor's
                # version/platform and contiguous part graph. Never an email rule.
                encoded = json.dumps(alias).encode('ascii')
                locations = list(re.finditer(re.escape(encoded), package_body))
                scanner.need(len(locations) == 1, 'npm-runtime-alias-context')
                found = locations[0]
                ranges.append((package_member.offset_data + found.start() + 1,
                               package_member.offset_data + found.end() - 1))
        member = archive.getmember('package/' + payload['path'])
        scanner.need(member.size == payload['size'], 'npm-runtime-payload-length')
        content = archive.extractfile(member).read()
        scanner.need(hashlib.sha256(content).hexdigest() == payload['sha256'], 'npm-runtime-payload-hash')
        if payload['path'] == 'runtime/part.bin':
            ranges.append((member.offset_data, member.offset_data + member.size))
        end = max(item.offset_data + (item.size + 511) // 512 * 512 for item in members)
        scanner.need(len(raw) - end >= 1024 and not any(raw[end:]), 'npm-runtime-trailing-data')
    scanner.scan_stream(io.BytesIO(data[:10]), 10)
    scanner.scan_stream(io.BytesIO(raw), len(raw), public_ranges=ranges)
    scanner.need(stamp(before) == stamp(file.lstat()), 'npm-runtime-changed')
    print(json.dumps({'kind': 'aglit-npm-runtime-privacy-v1', 'name': manifest['name'], 'version': manifest['version'],
                      'sha256': hashlib.sha256(data).hexdigest(),
                      'integrity': 'sha512-' + base64.b64encode(hashlib.sha512(data).digest()).decode(),
                      'members': sorted(expected)}, separators=(',', ':')))


if __name__ == '__main__':
    try:
        main()
    except scanner.Rejected as error:
        print('npm runtime privacy rejected: ' + str(error), file=sys.stderr); sys.exit(1)
    except Exception:
        print('npm runtime privacy rejected: inspection-incomplete', file=sys.stderr); sys.exit(1)
