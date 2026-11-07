#!/usr/bin/env python3
"""Stage pinned native Android shell/Node inputs; no VM or on-device binary downloads."""
import argparse
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import shutil
import struct
import subprocess
import sys
import tarfile
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
PREFIX = 'data/data/com.termux/files/usr/'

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
    dynamic = next((p for p in segments if p[0] == 2), None)
    if dynamic is None: return []
    entries = [struct.unpack_from('<qQ', data, offset) for offset in range(dynamic[2], dynamic[2]+dynamic[5], 16)]
    strings = next(value for tag,value in entries if tag == 5)
    load = next(p for p in segments if p[0] == 1 and p[3] <= strings < p[3]+p[5])
    start = load[2]+strings-load[3]
    return [data[start+value:data.index(b'\0',start+value)].decode() for tag,value in entries if tag == 1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--build-dir', type=Path, required=True)
    parser.add_argument('--ndk', type=Path, required=True)
    args = parser.parse_args()
    build = args.build_dir.resolve()
    if build == ROOT or ROOT in build.parents:
        parser.error('Generated native inputs must stay outside source')
    lock_bytes = (ROOT / 'packages/mobile-app/native/android-computer/runtime.lock.json').read_bytes()
    lock = json.loads(lock_bytes)
    cache = build / 'downloads'
    assets = build / 'assets/NativeComputer'
    libraries = build / 'jniLibs/arm64-v8a'
    for directory in (cache, assets / 'usr', libraries):
        directory.mkdir(parents=True, exist_ok=True)
    links = {}
    data_links = {}
    scripts = []
    for package in lock['packages']:
        archive = cache / (package['name'] + '.deb')
        if not archive.is_file() or hashlib.sha256(archive.read_bytes()).hexdigest() != package['sha256']:
            temporary = archive.with_suffix('.pending')
            with urllib.request.urlopen(lock['repository'] + package['path'], timeout=60) as source, temporary.open('wb') as target:
                shutil.copyfileobj(source, target)
            if temporary.stat().st_size != package['size'] or hashlib.sha256(temporary.read_bytes()).hexdigest() != package['sha256']:
                temporary.unlink()
                raise ValueError('Native package integrity mismatch: ' + package['name'])
            temporary.replace(archive)
        with tarfile.open(fileobj=io.BytesIO(payload(archive.read_bytes())), mode='r:*') as tar:
            members = {m.name.lstrip('./'): m for m in tar.getmembers()}
            def read(member, depth=0):
                if depth > 8: raise ValueError('Package link cycle')
                if member.isfile(): return tar.extractfile(member).read()
                if member.issym() or member.islnk():
                    target = str(PurePosixPath(member.name.lstrip('./')).parent / member.linkname) if member.issym() else member.linkname.lstrip('./')
                    # Package symlinks may contain ../; normalize without following host links.
                    import posixpath
                    return read(members[posixpath.normpath(target)], depth+1)
                raise ValueError('Regular package member required')
            for name, member in members.items():
                if not name.startswith(PREFIX) or member.isdir(): continue
                relative = name[len(PREFIX):]
                if relative.endswith('loader32'): continue
                # Development headers/static archives and desktop data are not runtime inputs.
                if relative.startswith('include/') or relative.startswith('lib/') and '.so' not in relative and not relative.startswith('lib/node_modules/'):
                    continue
                if relative.startswith('share/') and not relative.startswith(('share/doc/', 'share/LICENSES/')):
                    continue
                if '..' in PurePosixPath(relative).parts or not relative: raise ValueError('Unsafe native input')
                if member.issym() and relative.startswith('share/'):
                    import posixpath
                    target_name = posixpath.normpath(str(PurePosixPath(name).parent / member.linkname))
                    if target_name not in members:
                        # Shared license texts are supplied by pinned termux-licenses.
                        source = assets / 'usr' / target_name.removeprefix(PREFIX)
                        if not target_name.startswith(PREFIX) or not source.is_file():
                            raise ValueError('Unresolved shared native data: ' + target_name)
                        content = source.read_bytes()
                    else: content = read(member)
                else: content = read(member)
                is_elf = content.startswith(b'\x7fELF')
                if member.issym() and (not is_elf or relative.startswith("lib/")):
                    import posixpath
                    destination = posixpath.normpath(str(PurePosixPath(name).parent / member.linkname))
                    if not destination.startswith(PREFIX): raise ValueError('Native data link leaves its tool installation')
                    data_links[relative] = destination[len(PREFIX):]
                    stale = assets / 'usr' / relative
                    if stale.is_file() or stale.is_symlink(): stale.unlink()
                    continue
                executable = False
                if is_elf:
                    if content[:6] != b'\x7fELF\x02\x01' or struct.unpack_from('<H', content, 18)[0] != 183:
                        raise ValueError('ARM64 ELF input required')
                    phoff = struct.unpack_from('<Q', content, 32)[0]
                    phsize, phcount = struct.unpack_from('<HH', content, 54)
                    executable = any(struct.unpack_from('<I', content, phoff+i*phsize)[0] == 3 for i in range(phcount))
                if executable or relative.startswith('libexec/proot/loader'):
                    if relative not in ('bin/node', 'bin/bash', 'bin/proot', 'libexec/proot/loader', 'libexec/proot/loader32'):
                        continue
                    if relative.endswith('loader32'): continue
                    filename = 'libaglit_tool_' + relative.replace('/', '_').replace('-', '_') + '.so'
                    target = libraries / filename
                    target.write_bytes(content); target.chmod(0o755)
                    links[relative] = filename
                else:
                    target = assets / 'usr' / relative
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_bytes(content)
                    if member.mode & 0o111: scripts.append(relative)
        print('Verified ' + package['name'] + ' ' + package['version'], flush=True)
    if not {'bin/node', 'bin/bash', 'bin/proot', 'libexec/proot/loader'} <= links.keys():
        raise ValueError('Complete native executable closure required')
    host = 'darwin-x86_64' if sys.platform == 'darwin' else 'linux-x86_64'
    compiler = args.ndk / 'toolchains/llvm/prebuilt' / host / 'bin/aarch64-linux-android26-clang'
    if not compiler.is_file(): raise ValueError('Configured Android NDK compiler required')
    sources = ROOT / 'packages/mobile-app/android/app/src/main/cpp/native-computer'
    for source, output, flags in [
        ('launcher.c', 'libaglit_computer_launcher.so', ['-fPIE', '-pie']),
        ('ports.c', 'libaglit_computer_ports.so', ['-fPIC', '-shared', '-ldl']),
    ]:
        subprocess.run([str(compiler), '-O2', '-Wall', '-Wextra', '-Werror', '-Wl,-z,max-page-size=16384',
                        str(sources/source), *flags, '-o', str(libraries/output)], check=True)
    system = {'libc.so' ,'libm.so','libdl.so','liblog.so','libandroid.so','libz.so'}
    pending = list(libraries.glob('*.so')); checked = set()
    while pending:
        target = pending.pop()
        if target in checked: continue
        checked.add(target)
        try: dependencies = needed(target)
        except StopIteration: dependencies = []  # Static PRoot loader has no dynamic section.
        for name in dependencies:
            if name in system: continue
            relative = 'lib/' + name
            visited = set()
            while relative in data_links:
                if relative in visited: raise ValueError('Native library alias cycle')
                visited.add(relative)
                relative = data_links[relative]
            dependency = assets / 'usr' / relative
            if '/' in name or not dependency.is_file(): raise ValueError('Unresolved native dependency: ' + name)
            pending.append(dependency)
    manifest = {'version': 1, 'id': hashlib.sha256(lock_bytes + Path(__file__).read_bytes()).hexdigest(), 'executables': links, 'links': data_links, 'scripts': scripts}
    (assets / 'runtime.json').write_text(json.dumps(manifest, indent=2)+'\n')
    print(json.dumps({'nativeExecutables': len(links), 'dependencyClosure': len(checked), 'runtimeId': manifest['id']}))

if __name__ == '__main__':
    main()
