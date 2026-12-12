#!/usr/bin/env python3
"""Package the genuine owned fork with the exact pinned upstream runtime closure."""
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import tarfile

SOURCES = ['patch-native-memories.py', 'native-memory-backend.rs', 'native-memory-reader.rs',
           'native-memory-service.rs', 'native-memory-cli.rs', 'native-memory-idle.rs']

def sha(file):
    result = hashlib.sha256()
    with file.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            result.update(block)
    return result.hexdigest()

def launcher(platform):
    if platform == 'win32':
        return ('@echo off\r\nsetlocal\r\n'
                'if not defined AGLIT_CODEX_MEMORY_DESCRIPTOR if exist "%~dp0..\\..\\native-memory-backend.json" '
                'set "AGLIT_CODEX_MEMORY_DESCRIPTOR=%~dp0..\\..\\native-memory-backend.json"\r\n'
                'if "%~1"=="memories" goto native_memory_admin\r\n'
                'if "%~1"=="--share-global-memories" goto native_memory_admin\r\n'
                'if "%~1"=="--validate-memory-harness" goto native_memory_admin\r\n'
                '"%~dp0bin\\codex.exe" -c features.memories=true -c memories.generate_memories=true -c memories.use_memories=true -c memories.dedicated_tools=true %*\r\nexit /b %errorlevel%\r\n'
                ':native_memory_admin\r\n"%~dp0bin\\codex.exe" %*\r\nexit /b %errorlevel%\r\n').encode()
    return ("#!/bin/sh\nset -eu\n"
            'base=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)\n'
            'if [ -z "${AGLIT_CODEX_MEMORY_DESCRIPTOR:-}" ] && [ -f "$base/../../native-memory-backend.json" ]; then\n'
            '  AGLIT_CODEX_MEMORY_DESCRIPTOR="$base/../../native-memory-backend.json"\n'
            '  export AGLIT_CODEX_MEMORY_DESCRIPTOR\nfi\n'
            'case "${1:-}" in\n'
            '  memories|--share-global-memories|--validate-memory-harness) exec "$base/bin/codex" "$@" ;;\n'
            'esac\n'
            'exec "$base/bin/codex" -c features.memories=true -c memories.generate_memories=true -c memories.use_memories=true -c memories.dedicated_tools=true "$@"\n').encode()

def package(root, output, binaries, original, archive, source_commit):
    release = json.loads((root / 'packages/runtime-api/provider/codex-release.json').read_text(encoding='utf-8'))
    platform, arch = original['platform'], original['arch']
    if (platform, arch) not in [('darwin', 'arm64'), ('win32', 'x64')]:
        raise RuntimeError('Pinned runtime closure is available for macOS arm64 and Windows x64')
    suffix = '.exe' if platform == 'win32' else ''
    provenance_path = root / ('scripts/codex/native-memory-' + ('macos' if platform == 'darwin' else 'windows') + '-provenance.json')
    provenance = json.loads(provenance_path.read_text(encoding='utf-8'))
    official = provenance['source']
    expected_sha = official.get('sha256', official.get('tarballSha256'))
    expected_size = official.get('bytes', official.get('tarballBytes'))
    if official['version'] != release['version'] + ('-darwin-arm64' if platform == 'darwin' else '-win32-x64'):
        raise RuntimeError('Official runtime version does not match the fork')
    if archive.is_symlink() or not archive.is_file() or archive.stat().st_size != expected_size or sha(archive) != expected_sha:
        raise RuntimeError('Exact pinned official npm archive required')
    if output.exists() or output.is_symlink():
        raise RuntimeError('Preserve existing output')
    prefix = 'package/vendor/' + ('aarch64-apple-darwin/' if platform == 'darwin' else 'x86_64-pc-windows-msvc/')
    admitted = {}
    with tarfile.open(archive, 'r:gz') as tar:
        members = tar.getmembers()
        if len(members) > 512 or sum(m.size for m in members) > 768 * 1024 * 1024:
            raise RuntimeError('Unexpected official runtime archive bounds')
        for member in members:
            if not member.name.startswith(prefix):
                continue
            relative = member.name[len(prefix):]
            if not relative or member.isdir():
                continue
            path = PurePosixPath(relative)
            if (not member.isfile() or path.is_absolute() or any(p in ('', '.', '..') for p in path.parts)
                    or '\\' in relative or ':' in relative or relative in admitted):
                raise RuntimeError('Unexpected official runtime entry')
            if relative == 'bin/codex' + suffix:
                continue
            if not (relative == 'bin/codex-code-mode-host' + suffix or relative == 'codex-package.json'
                    or relative.startswith('codex-resources/') or relative.startswith('codex-path/')):
                raise RuntimeError('Unrecognized official runtime entry')
            admitted[relative] = member
        required = ['bin/codex-code-mode-host' + suffix, 'codex-package.json', 'codex-path/rg' + suffix]
        if platform == 'win32':
            required += ['codex-resources/codex-command-runner.exe', 'codex-resources/codex-windows-sandbox-setup.exe']
        if not all(name in admitted for name in required):
            raise RuntimeError('Incomplete official runtime closure')
        output.mkdir(parents=True)
        for name, member in admitted.items():
            destination = output / name
            destination.parent.mkdir(parents=True, exist_ok=True)
            with tar.extractfile(member) as source, destination.open('xb') as target:
                shutil.copyfileobj(source, target)
            destination.chmod(0o755 if member.mode & 0o111 else 0o644)
    receipts = {}
    for name in ['codex', 'aglit-codex-memory-backend']:
        source = binaries[name]
        if source.is_symlink() or not source.is_file():
            raise RuntimeError('Genuine completed native binary required')
        target = output / 'bin' / (name + suffix)
        shutil.copy2(source, target)
        receipts[name] = {'file': target.relative_to(output).as_posix(), 'sha256': sha(target), 'bytes': target.stat().st_size}
    name = 'aglit-codex.cmd' if platform == 'win32' else 'aglit-codex'
    (output / name).write_bytes(launcher(platform))
    (output / name).chmod(0o755)
    receipts['aglit-codex'] = {'file': name, 'sha256': sha(output / name), 'bytes': (output / name).stat().st_size}
    files = {file.relative_to(output).as_posix(): {'sha256': sha(file), 'bytes': file.stat().st_size}
             for file in sorted(output.rglob('*')) if file.is_file()}
    receipt = {**original, 'sourceCommit': source_commit,
               'compiledSourceCommit': original.get('compiledSourceCommit', original['sourceCommit']), 'binaries': receipts,
               'runtimeClosure': 1, 'runtimeFiles': files,
               'runtimeProvenance': {'version': 1, 'packageVersion': official['version'], 'archiveSha256': expected_sha,
                                     'provenanceSha256': sha(provenance_path)},
               'verifiedRetrieval': False}
    receipt.pop('generation', None)
    if original.get('generation'):
        receipt['repackedFrom'] = original['generation']
    receipt['generation'] = hashlib.sha256(json.dumps(receipt, sort_keys=True, separators=(',', ':')).encode()).hexdigest()[:24]
    (output / 'receipt.json').write_bytes((json.dumps(receipt, indent=2) + '\n').encode())
    validate(root, output, False)
    return receipt

def validate(root, directory, require_retrieval=True):
    """Validate every byte before activation; no unmanifested runtime is admitted."""
    receipt_file = directory / 'receipt.json'
    if receipt_file.is_symlink() or not receipt_file.is_file() or receipt_file.stat().st_size > 262144:
        raise RuntimeError('Bounded original runtime receipt required')
    receipt = json.loads(receipt_file.read_text(encoding='utf-8'))
    release = json.loads((root / 'packages/runtime-api/provider/codex-release.json').read_text(encoding='utf-8'))
    platform, arch = receipt.get('platform'), receipt.get('arch')
    if (platform, arch) not in [('darwin', 'arm64'), ('win32', 'x64')]:
        raise RuntimeError('Unsupported runtime platform')
    if (receipt.get('version') != 1 or receipt.get('runtimeClosure') != 1
            or receipt.get('nativeMemoryWorkflow') != 2 or receipt.get('nativeMemoryProtocol') != 1
            or receipt.get('distribution') != 'development' or receipt.get('revision') != release['revision']
            or receipt.get('codexVersion') != release['version']
            or (require_retrieval and receipt.get('verifiedRetrieval') is not True)):
        raise RuntimeError('Complete genuine native runtime and retrieval proof required')
    provenance_file = root / ('scripts/codex/native-memory-' + ('macos' if platform == 'darwin' else 'windows') + '-provenance.json')
    official = json.loads(provenance_file.read_text(encoding='utf-8'))['source']
    expected_provenance = {'version': 1, 'packageVersion': official['version'],
                           'archiveSha256': official.get('sha256', official.get('tarballSha256')),
                           'provenanceSha256': sha(provenance_file)}
    if receipt.get('runtimeProvenance') != expected_provenance:
        raise RuntimeError('Pinned official runtime provenance required')
    files = receipt.get('runtimeFiles')
    if not isinstance(files, dict) or not 4 <= len(files) <= 512:
        raise RuntimeError('Bounded closed runtime manifest required')
    suffix = '.exe' if platform == 'win32' else ''
    launcher_name = 'aglit-codex.cmd' if platform == 'win32' else 'aglit-codex'
    binaries = {'codex': 'bin/codex' + suffix,
                'aglit-codex-memory-backend': 'bin/aglit-codex-memory-backend' + suffix,
                'aglit-codex': launcher_name}
    required = list(binaries.values()) + ['bin/codex-code-mode-host' + suffix, 'codex-package.json', 'codex-path/rg' + suffix]
    if platform == 'win32':
        required += ['codex-resources/codex-command-runner.exe', 'codex-resources/codex-windows-sandbox-setup.exe']
    if not all(name in files for name in required):
        raise RuntimeError('Incomplete native runtime closure')
    actual = set()
    total = 0
    for file in directory.rglob('*'):
        if file.is_symlink():
            raise RuntimeError('No runtime symlinks are admitted')
        if file.is_file() and file != receipt_file:
            actual.add(file.relative_to(directory).as_posix())
        elif not file.is_dir() and file != receipt_file:
            raise RuntimeError('Unexpected runtime file type')
    if actual != set(files):
        raise RuntimeError('Unmanifested or missing runtime file')
    for name, item in files.items():
        path = PurePosixPath(name)
        if (path.is_absolute() or any(part in ('', '.', '..') for part in path.parts)
                or '\\' in name or ':' in name or any(ord(c) < 32 for c in name)
                or not (name in required or name.startswith('codex-resources/') or name.startswith('codex-path/'))):
            raise RuntimeError('Unexpected runtime path')
        if not isinstance(item, dict) or set(item) != {'sha256', 'bytes'} or not re.fullmatch('[a-f0-9]{64}', str(item['sha256'])):
            raise RuntimeError('Invalid runtime manifest record')
        file = directory / name
        size = file.stat().st_size
        total += size
        if size != item['bytes'] or size > 512 * 1024 * 1024 or total > 1024 * 1024 * 1024 or sha(file) != item['sha256']:
            raise RuntimeError('Native runtime changed')
    for name, filename in binaries.items():
        if receipt['binaries'].get(name) != {'file': filename, **files[filename]}:
            raise RuntimeError('Native entry manifest mismatch')
    package_metadata = json.loads((directory / 'codex-package.json').read_text(encoding='utf-8'))
    expected_metadata = {'layoutVersion': 1, 'version': release['version'],
                         'target': 'aarch64-apple-darwin' if platform == 'darwin' else 'x86_64-pc-windows-msvc',
                         'variant': 'codex', 'entrypoint': 'bin/codex' + suffix,
                         'resourcesDir': 'codex-resources', 'pathDir': 'codex-path'}
    if package_metadata != expected_metadata:
        raise RuntimeError('Unexpected upstream install context')
    if (directory / launcher_name).read_bytes() != launcher(platform):
        raise RuntimeError('Unexpected standalone launcher')
    return receipt

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--from-artifacts', type=Path, required=True)
    parser.add_argument('--runtime-archive', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    options = parser.parse_args()
    root = Path(__file__).resolve().parents[2]
    source = options.from_artifacts.resolve(strict=True)
    original = json.loads((source / 'receipt.json').read_text(encoding='utf-8'))
    release = json.loads((root / 'packages/runtime-api/provider/codex-release.json').read_text(encoding='utf-8'))
    if (original.get('version') != 1 or original.get('nativeMemoryWorkflow') != 2
            or original.get('nativeMemoryProtocol') != 1 or original.get('revision') != release['revision']
            or original.get('codexVersion') != release['version'] or original.get('verifiedRetrieval') is not False):
        raise RuntimeError('Original unadopted genuine native build receipt required')
    expected = {'scripts/codex/' + name: sha(root / 'scripts/codex' / name) for name in SOURCES}
    if original.get('sources') != expected:
        raise RuntimeError('Native Rust inputs changed; rebuild instead of repack')
    binaries = {}
    for name in ['codex', 'aglit-codex-memory-backend']:
        item = original['binaries'][name]
        relative = PurePosixPath(item['file'])
        if relative.is_absolute() or '..' in relative.parts or '\\' in item['file']:
            raise RuntimeError('Invalid original binary path')
        file = source / str(relative)
        if file.is_symlink() or not file.is_file() or file.stat().st_size != item['bytes'] or sha(file) != item['sha256']:
            raise RuntimeError('Original genuine binary changed')
        binaries[name] = file
    metadata = root / 'source.json'
    if metadata.is_file():
        commit = json.loads(metadata.read_text(encoding='utf-8'))['sourceCommit']
    else:
        import subprocess
        commit = subprocess.check_output(['git', '-C', str(root), 'rev-parse', 'HEAD'], text=True).strip()
        subprocess.run(['git', '-C', str(root), 'diff', '--quiet', 'HEAD', '--',
                        'scripts/codex/package-native-memory-runtime.py',
                        'scripts/codex/native-memory-macos-provenance.json',
                        'scripts/codex/native-memory-windows-provenance.json'], check=True)
    if not re.fullmatch('[a-f0-9]{40}', commit):
        raise RuntimeError('Canonical package source required')
    receipt = package(root, options.output.resolve(), binaries, original, options.runtime_archive.resolve(strict=True), commit)
    print('Packaged complete native runtime; genuine default retrieval remains required:', receipt['generation'])

if __name__ == '__main__':
    main()

