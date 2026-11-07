#!/usr/bin/env python3
"""Stage pinned native Android shell/Node inputs; no VM or on-device binary downloads."""
import argparse
import hashlib
import importlib.util
import io
import json
from pathlib import Path, PurePosixPath
import shutil
import struct
import tarfile
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
PREFIX = 'data/data/com.termux/files/usr/'

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--build-dir', type=Path, required=True)
    args = parser.parse_args()
    build = args.build_dir.resolve()
    if build == ROOT or ROOT in build.parents:
        parser.error('Generated native inputs must stay outside source')
    spec = importlib.util.spec_from_file_location('android_linux_inputs', ROOT / 'scripts/mobile/prepare-android-linux.py')
    helper = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(helper)
    lock_bytes = (ROOT / 'packages/mobile-app/native/android-computer/runtime.lock.json').read_bytes()
    lock = json.loads(lock_bytes)
    cache = build / 'downloads'
    assets = build / 'assets/NativeComputer'
    libraries = build / 'jniLibs/arm64-v8a'
    for directory in (cache, assets / 'usr', libraries):
        directory.mkdir(parents=True, exist_ok=True)
    links = {}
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
        with tarfile.open(fileobj=io.BytesIO(helper.payload(archive.read_bytes())), mode='r:*') as tar:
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
        print('Verified ' + package['name'] + ' ' + package['version'], flush=True)
    if not {'bin/node', 'bin/bash', 'bin/proot', 'libexec/proot/loader'} <= links.keys():
        raise ValueError('Complete native executable closure required')
    system = {'libc.so','libm.so','libdl.so','liblog.so','libandroid.so','libz.so'}
    pending = list(libraries.glob('*.so')); checked = set()
    while pending:
        target = pending.pop()
        if target in checked: continue
        checked.add(target)
        try: dependencies = helper.needed(target)
        except StopIteration: dependencies = []  # Static PRoot loader has no dynamic section.
        for name in dependencies:
            if name in system: continue
            dependency = assets / 'usr/lib' / name
            if '/' in name or not dependency.is_file(): raise ValueError('Unresolved native dependency: ' + name)
            pending.append(dependency)
    manifest = {'version': 1, 'id': hashlib.sha256(lock_bytes).hexdigest(), 'executables': links}
    (assets / 'runtime.json').write_text(json.dumps(manifest, indent=2)+'\n')
    print(json.dumps({'nativeExecutables': len(links), 'dependencyClosure': len(checked), 'runtimeId': manifest['id']}))

if __name__ == '__main__':
    main()
