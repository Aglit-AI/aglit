#!/usr/bin/env python3
"""Stage pinned Android QEMU native inputs outside source. Never downloads code on a phone.

This is a development input preparer, not production licence/source-offer qualification.
Debian image provisioning stays the shared native/linux/guest implementation.
"""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import struct
import tarfile
import urllib.request

ROOT = Path(__file__).resolve().parents[2]

def payload(archive):
    if not archive.startswith(b'!<arch>\n'):
        raise ValueError('Debian ar archive required')
    offset = 8
    while offset + 60 <= len(archive):
        header = archive[offset:offset+60]
        if header[58:60] != b'`\n':
            raise ValueError('Invalid ar header')
        size = int(header[48:58]); name = header[:16].decode().strip().rstrip('/')
        start = offset + 60
        if start + size > len(archive):
            raise ValueError('Truncated archive')
        if name.startswith('data.tar'):
            return archive[start:start+size]
        offset = start + size + (size % 2)
    raise ValueError('Debian data member missing')

def needed(path):
    data = path.read_bytes()
    if data[:6] != b'\x7fELF\x02\x01': raise ValueError('ELF64 little-endian runtime required')
    phoff = struct.unpack_from('<Q', data, 32)[0]
    phsize, phcount = struct.unpack_from('<HH', data, 54)
    segments = [struct.unpack_from('<IIQQQQQQ', data, phoff+i*phsize) for i in range(phcount)]
    dynamic = next(p for p in segments if p[0] == 2)
    entries = [struct.unpack_from('<qQ', data, offset) for offset in range(dynamic[2], dynamic[2]+dynamic[5], 16)]
    strings = next(value for tag,value in entries if tag == 5)
    load = next(p for p in segments if p[0] == 1 and p[3] <= strings < p[3]+p[5])
    start = load[2]+strings-load[3]
    return [data[start+value:data.index(b'\0',start+value)].decode() for tag,value in entries if tag == 1]

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--build-dir', type=Path, required=True)
    parser.add_argument('--linux-image', type=Path)
    parser.add_argument('--image-sha256')
    parser.add_argument('--kernel', type=Path)
    parser.add_argument('--kernel-sha256')
    parser.add_argument('--initrd', type=Path)
    parser.add_argument('--initrd-sha256')
    args = parser.parse_args()
    build = args.build_dir.resolve()
    if build == ROOT or ROOT in build.parents:
        parser.error('Generated native inputs must stay outside source')
    if bool(args.linux_image) != bool(args.image_sha256):
        parser.error('Supply both an admitted v2 image and its SHA256')
    boot_inputs = (args.kernel, args.kernel_sha256, args.initrd, args.initrd_sha256)
    if any(boot_inputs) and not all(boot_inputs) or bool(args.linux_image) != bool(all(boot_inputs)):
        parser.error('Supply the guest image with its verified kernel, initrd and SHA256 pairs')
    lock_bytes = (ROOT / 'packages/mobile-app/native/linux/android-runtime.lock.json').read_bytes()
    lock = json.loads(lock_bytes)
    libraries = build / 'jniLibs/arm64-v8a'
    assets = build / 'assets/LinuxBootstrap'
    dependencies = build / 'assets/LinuxLibraries'
    cache = build / 'downloads'
    for directory in (libraries, assets, cache, dependencies):
        directory.mkdir(parents=True, exist_ok=True)
    copied = {}
    def write(path, content):
        digest = hashlib.sha256(content).hexdigest()
        if path.name in copied and copied[path.name] != digest:
            raise ValueError('Conflicting native input: ' + path.name)
        copied[path.name] = digest
        if not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest() != digest:
            path.write_bytes(content)
    for package in lock['packages']:
        archive = cache / (package['name'] + '.deb')
        if not archive.is_file() or hashlib.sha256(archive.read_bytes()).hexdigest() != package['sha256']:
            temporary = archive.with_suffix('.pending')
            request = urllib.request.Request(lock['repository'] + package['path'])
            with urllib.request.urlopen(request, timeout=60) as response, temporary.open('wb') as target:
                shutil.copyfileobj(response, target)
            if temporary.stat().st_size != package['size'] or hashlib.sha256(temporary.read_bytes()).hexdigest() != package['sha256']:
                temporary.unlink(); raise ValueError('Package integrity mismatch: ' + package['name'])
            temporary.replace(archive)
        with tarfile.open(fileobj=io.BytesIO(payload(archive.read_bytes())), mode='r:*') as tar:
            members = {item.name.lstrip('./'): item for item in tar.getmembers()}
            def read(member, depth=0):
                if depth > 8: raise ValueError('Archive link cycle')
                if member.isfile(): return tar.extractfile(member).read()
                if member.issym() or member.islnk():
                    parent = PurePosixPath(member.name.lstrip('./')).parent
                    target = str(parent / member.linkname) if member.issym() else member.linkname.lstrip('./')
                    return read(members[target], depth+1)
                raise ValueError('Regular package file required')
            for name, member in members.items():
                path = PurePosixPath(name)
                if path.name == 'qemu-system-aarch64' and '/bin/' in name:
                    write(libraries / 'libaglit_linux_qemu.so', read(member))
                elif '/lib/' in name and path.name.startswith('lib') and '.so' in path.name:
                    write(dependencies / path.name, read(member))
                elif path.name == 'edk2-aarch64-code.fd':
                    write(assets / path.name, read(member))
                elif '/share/doc/' in name and member.isfile() and path.name.lower() in ('copyright', 'license', 'copying', 'notice'):
                    notices = build / 'assets/LinuxNotices'; notices.mkdir(exist_ok=True)
                    (notices / (package['name'] + '-' + path.name)).write_bytes(read(member))
        print('Verified ' + package['name'] + ' ' + package['version'], flush=True)
    executable = libraries / 'libaglit_linux_qemu.so'
    if not executable.is_file() or not (assets / 'edk2-aarch64-code.fd').is_file():
        raise ValueError('Complete QEMU executable and ARM64 firmware required')
    # Package only the actual ELF dependency closure, not all Termux plugins/utilities.
    system = {'libc.so','libm.so','libdl.so','liblog.so','libandroid.so','libz.so'}
    required = set()
    pending = needed(executable)
    while pending:
        name = pending.pop()
        if name in required or name in system: continue
        if '/' in name or not (dependencies / name).is_file():
            raise ValueError('Unresolved native dependency: ' + name)
        required.add(name); pending.extend(needed(dependencies / name))
    for name in list(copied):
        candidate = dependencies / name
        if candidate.is_file() and name not in required:
            candidate.unlink(); del copied[name]
    executable.chmod(0o755)
    if args.linux_image:
        digest = hashlib.file_digest(args.linux_image.open('rb'), 'sha256').hexdigest()
        if digest != args.image_sha256:
            raise ValueError('Guest image integrity mismatch')
        with args.linux_image.open('rb') as image:
            header = image.read(104)
        if len(header) != 104 or header[:8] != b'QFI\xfb\0\0\0\3' or any(header[8:20]) or any(header[32:36]) or header[79] & 4:
            raise ValueError('Standalone unencrypted QCOW2 v3 guest required')
        destination = assets / 'debian-containers-v2.qcow2'
        if not destination.exists(): shutil.copyfile(args.linux_image, destination)
        elif hashlib.file_digest(destination.open('rb'), 'sha256').hexdigest() != digest:
            raise ValueError('Preserve the existing guest input; select an explicit new build directory')
    boot = None
    if args.linux_image:
        boot = {'version': 1, 'kernelSha256': args.kernel_sha256, 'initrdSha256': args.initrd_sha256}
        for name, source, expected in (('linux-kernel', args.kernel, args.kernel_sha256), ('linux-initrd', args.initrd, args.initrd_sha256)):
            if len(expected) != 64 or any(c not in '0123456789abcdef' for c in expected) or hashlib.file_digest(source.open('rb'), 'sha256').hexdigest() != expected:
                raise ValueError('Boot input integrity mismatch: ' + name)
            destination = assets / name
            if destination.exists() and hashlib.file_digest(destination.open('rb'), 'sha256').hexdigest() != expected:
                raise ValueError('Preserve existing boot inputs; select a new build directory')
            if not destination.exists(): shutil.copyfile(source, destination)
        if (assets / 'linux-kernel').read_bytes()[56:60] != b'ARM\x64':
            raise ValueError('ARM64 Linux kernel Image required')
        (assets / 'boot.json').write_text(json.dumps(boot, indent=2) + '\n')
    receipt = {'kind': 'aglit-android-linux-inputs-v1', 'lockSha256': hashlib.sha256(lock_bytes).hexdigest(),
               'files': copied, 'guestSha256': args.image_sha256, 'boot': boot}
    (build / 'inputs.json').write_text(json.dumps(receipt, indent=2) + '\n')
    (assets / 'runtime-id.txt').write_text(receipt['lockSha256'] + '\n')
    print(json.dumps({'buildDir': str(build), 'nativeFiles': len(copied), 'guestStaged': bool(args.linux_image)}))

if __name__ == '__main__':
    main()
