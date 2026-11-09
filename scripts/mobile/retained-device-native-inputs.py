#!/usr/bin/env python3
"""Validate an immutable retained export; never mutate a native build-cache cohort."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import stat
import sys
import time


def digest(path):
    value = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(4 * 1024 * 1024), b''):
            value.update(block)
    return value.hexdigest()


def owned(path, directory=False):
    value = path.lstat()
    if path.resolve() != path or value.st_uid != os.getuid() or value.st_mode & 0o022:
        raise RuntimeError('Original owned retained component path required')
    if directory:
        if not stat.S_ISDIR(value.st_mode):
            raise RuntimeError('Owned retained directory required')
    elif not stat.S_ISREG(value.st_mode) or value.st_nlink != 1:
        raise RuntimeError('Owned single-link retained file required')


def settings(root):
    codex = root / 'rust-target/aarch64-apple-ios/release/libaglit_mobile_codex.a'
    framework = root / 'vitre/aglit-vitre-embed/build/bin/iosArm64/debugFramework/AglitVitre.framework'
    proxy = root / 'proxy/aglit-oauth-proxy-device-arm64.a'
    quoted = lambda path: '"' + str(path).replace('\\', '\\\\').replace('"', '\\"') + '"'
    values = {
        'AGLIT_MOBILE_CODEX_LDFLAGS': quoted(codex) + ' -lresolv -liconv -framework Security -framework SystemConfiguration -framework CFNetwork',
        'AGLIT_MOBILE_CODEX_SWIFT_FLAGS': '-D AGLIT_CODEX_EMBEDDED',
        'AGLIT_MOBILE_VITRE_LDFLAGS': '-framework AglitVitre',
        'AGLIT_MOBILE_VITRE_SWIFT_FLAGS': '-D AGLIT_VITRE_EMBEDDED',
        'AGLIT_MOBILE_PROXY_LDFLAGS': quoted(proxy) + ' -framework Foundation -framework CoreFoundation -framework Security -lresolv',
        'AGLIT_MOBILE_PROXY_SWIFT_FLAGS': '-D AGLIT_PROXY_EMBEDDED',
        'FRAMEWORK_SEARCH_PATHS': '$(inherited) ' + quoted(framework.parent),
    }
    return [key + '=' + value for key, value in values.items()]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--bundle', required=True, type=Path)
    parser.add_argument('--bundle-sha256', required=True)
    parser.add_argument('--native-input-root', required=True, type=Path)
    parser.add_argument('--consumer-pid', type=int)
    parser.add_argument('--validate-only', action='store_true')
    args = parser.parse_args()
    if sys.platform != 'darwin' or os.uname().machine != 'arm64':
        raise RuntimeError('Original Darwin arm64 native runner required')
    root, source = args.bundle.absolute(), args.native_input_root.absolute()
    owned(root, True); owned(source, True)
    if root.stat().st_mode & 0o077:
        raise RuntimeError('Private retained component package required')
    if not re.fullmatch('[a-f0-9]{64}', args.bundle_sha256):
        raise RuntimeError('Pinned retained component manifest hash required')
    manifest = root / 'retained-components.json'; owned(manifest)
    if manifest.stat().st_size > 4 * 1024 * 1024 or digest(manifest) != args.bundle_sha256:
        raise RuntimeError('Retained component export manifest changed')
    retained = json.loads(manifest.read_text())
    if retained.get('kind') != 'aglit-retained-device-native-components-v1' or retained.get('version') != 1:
        raise RuntimeError('Exact retained device component export required')
    original_file = root / 'source-original-manifest.json'; owned(original_file)
    if original_file.stat().st_size > 4 * 1024 * 1024 or digest(original_file) != retained['sourceManifestSha256']:
        raise RuntimeError('Original completed component provenance changed')
    original = json.loads(original_file.read_text())
    identity = original['inputs']
    module_file = source / 'scripts/mobile/release-native-inputs.py'; owned(module_file)
    if digest(module_file) != identity['inputs'].get('scripts/mobile/release-native-inputs.py'):
        raise RuntimeError('Original native input validator changed')
    sys.dont_write_bytecode = True
    spec = importlib.util.spec_from_file_location('retained_original_native_validator', module_file)
    helper = importlib.util.module_from_spec(spec); sys.modules[spec.name] = helper; spec.loader.exec_module(helper)
    fingerprint = hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()
    if retained['owner'] != helper.OWNER or original['owner'] != helper.OWNER or fingerprint != original['fingerprint'] or fingerprint != retained['sourceFingerprint']:
        raise RuntimeError('Completed native source identity changed')
    if original.get('target') != 'iphoneos' or original.get('architecture') != 'arm64' or original.get('minimumIOS') != '15.1':
        raise RuntimeError('Exact physical iOS arm64 components required')
    os.environ['PATH'] = str(Path.home() / '.cargo/bin') + os.pathsep + os.environ.get('PATH', '')
    go = str(os.environ.get('AGLIT_MOBILE_GO') or Path.home() / '.aglit-ai/toolchains/go1.26.10/bin/go')
    java = os.environ.get('JAVA_HOME') or helper.output(['/usr/libexec/java_home', '-v', '21'])
    actual = {'inputs': helper.native_source_inputs(),
              'rust': helper.output(['rustup', 'run', '1.95.0', 'rustc', '--version']),
              'go': helper.output([go, 'version']),
              'java': helper.output([str(Path(java) / 'bin/java'), '-version']),
              'sdk': helper.output(['xcrun', '--sdk', 'iphoneos', '--show-sdk-version']),
              'sdkPath': helper.output(['xcrun', '--sdk', 'iphoneos', '--show-sdk-path']),
              'xcode': helper.output(['xcodebuild', '-version']), 'target': 'iphoneos-arm64-15.1'}
    if actual != identity or 'aarch64-apple-ios' not in helper.output(['rustup', 'target', 'list', '--installed', '--toolchain', '1.95.0']).splitlines():
        raise RuntimeError('Native source, compiler, toolchain or SDK identity changed')
    artifact_root = root / 'artifacts'; owned(artifact_root, True)
    entries = retained['files']
    if not isinstance(entries, dict) or not entries or len(entries) > 50000:
        raise RuntimeError('Bounded complete component inventory required')
    actual_names = set()
    for folder, directories, files in os.walk(artifact_root, followlinks=False):
        for name in directories + files:
            path = Path(folder) / name; relative = str(path.relative_to(root)); actual_names.add(relative)
            item = entries.get(relative); value = path.lstat()
            if not item or value.st_uid != os.getuid() or stat.S_IMODE(value.st_mode) != item['mode'] or value.st_mode & 0o022:
                raise RuntimeError('Retained component inventory or ownership changed')
            if item['kind'] == 'symlink':
                target = os.readlink(path)
                if not stat.S_ISLNK(value.st_mode) or os.path.isabs(target) or target != item['target'] or not path.resolve().is_relative_to(artifact_root):
                    raise RuntimeError('Retained framework symlink changed')
            elif item['kind'] == 'directory':
                if not stat.S_ISDIR(value.st_mode) or path.is_symlink(): raise RuntimeError('Retained framework directory changed')
            elif item['kind'] == 'file':
                if not stat.S_ISREG(value.st_mode) or value.st_nlink != 1 or value.st_size != item['bytes'] or digest(path) != item['sha256']:
                    raise RuntimeError('Retained component bytes changed')
            else: raise RuntimeError('Closed retained component entry required')
    if actual_names != set(entries) or set(retained['artifacts']) != {'codex', 'vitre', 'proxy'}:
        raise RuntimeError('Complete retained framework and component set required')
    original_root = Path(original['manifestPath']).parent
    if original_root.name != fingerprint or original['xcodebuildArgs'] != settings(original_root):
        raise RuntimeError('Original native build settings changed')
    for name, artifact in retained['artifacts'].items():
        relative = Path(artifact['retainedRelativePath'])
        if relative.is_absolute() or '..' in relative.parts or not relative.parts or relative.parts[0] != 'artifacts':
            raise RuntimeError('Closed retained artifact path required')
        path = root / relative; owned(path)
        saved = original['artifacts'][name]
        if saved['path'] != str(original_root / relative.relative_to('artifacts')) or artifact['sourcePath'] != saved['path'] or artifact['sha256'] != saved['sha256'] or artifact['bytes'] != saved['bytes']:
            raise RuntimeError('Retained artifact custody differs from original component')
        # Reuse the exact committed validator for full SHA, arm64 and native C ABI proof.
        if helper.device_archive(path) != {**saved, 'path': str(path)}:
            raise RuntimeError('Retained physical-device artifact validation failed')
    if digest(manifest) != args.bundle_sha256 or digest(original_file) != retained['sourceManifestSha256']:
        raise RuntimeError('Retained provenance changed during validation')
    result = {'kind': 'aglit-retained-native-input-consumption-v1', 'sourceFingerprint': fingerprint,
              'nativeInputSourceRef': retained['nativeInputSourceRef'], 'nativeInputSourceRoot': str(source),
              'bundleRoot': str(root), 'bundleManifestSha256': args.bundle_sha256,
              'originalManifestSha256': retained['sourceManifestSha256'], 'validatedOnly': args.validate_only,
              'sourceIdentityAndSdkExact': True, 'completeFrameworkAndArchivesVerified': True,
              'globalCacheMutated': False, 'cohortRelabeled': False, 'at': time.time()}
    if not args.validate_only:
        if not args.consumer_pid or args.consumer_pid < 1:
            raise RuntimeError('Live original native archive consumer required')
        consumer = helper.occurrence(args.consumer_pid)
        if consumer is None:
            raise RuntimeError('Live original native archive consumer required')
        directory = root / 'consumers'
        if not directory.exists(): directory.mkdir(mode=0o700)
        owned(directory, True)
        pin = directory / (str(args.consumer_pid) + '-' + os.urandom(16).hex() + '.json')
        pin_bytes = (json.dumps({'owner': helper.OWNER, 'sourceFingerprint': fingerprint, 'occurrence': consumer,
                                 'bundleManifestSha256': args.bundle_sha256}, sort_keys=True) + '\n').encode()
        with pin.open('xb') as stream: os.chmod(pin, 0o600); stream.write(pin_bytes)
        if helper.occurrence(args.consumer_pid) != consumer:
            pin.unlink(); raise RuntimeError('Native consumer changed during retained admission')
        result.update(xcodebuildArgs=settings(artifact_root), consumerPinPath=str(pin),
                      consumerPinSha256=hashlib.sha256(pin_bytes).hexdigest())
    print(json.dumps(result))


if __name__ == '__main__':
    try: main()
    except Exception as error:
        print('Retained native inputs unavailable: ' + str(error), file=sys.stderr)
        sys.exit(1)
