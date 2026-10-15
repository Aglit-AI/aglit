"""Seed unchanged iPhone resources from an admitted unsigned archive; no native code."""
import hashlib
import importlib.util
import json
from pathlib import Path
import plistlib
import subprocess
import sys
import tarfile


def sha(data):
    return hashlib.sha256(data).hexdigest()


def main():
    config_path = Path(sys.argv[1])
    if config_path.is_symlink() or config_path.stat().st_mode & 0o077:
        raise ValueError('Private resource-cache configuration required')
    c = json.loads(config_path.read_text())
    helper = Path(__file__).with_name('prepare-retained-ios-physical.py')
    spec = importlib.util.spec_from_file_location('physical_custody', helper)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.assert_build_lease()
    root, output, archive = map(Path, (c['sourceRoot'], c['output'], c['archive']))
    def git(*args):
        return subprocess.check_output(['git', *args], cwd=root)
    if git('rev-parse', 'HEAD').decode().strip() != c['source']:
        raise ValueError('Selected resource source changed')
    if module.digest(archive) != c['archiveSha256']:
        raise ValueError('Admitted native archive changed')
    receipt = json.loads((archive.parent / 'download.json').read_text())
    if receipt['sha256'] != c['archiveSha256']:
        raise ValueError('Original archive receipt mismatch')
    base = 'AglitAI.xcarchive/Products/Applications/AglitAI.app/'
    with tarfile.open(archive) as tar:
        def read(name):
            member = tar.getmember(name)
            if not member.isfile():
                raise ValueError('Resource input must be a regular archive member')
            return tar.extractfile(member).read()
        proof = json.loads(read('provenance.json'))
        if proof['source'] != receipt['source'] or proof['cloudBuildId'] != receipt['id']:
            raise ValueError('Admitted native source mismatch')
        info = plistlib.loads(read(base + 'Info.plist'))
        if sha(read(base + info['CFBundleExecutable'])) != proof['binarySha256']:
            raise ValueError('Admitted unsigned native binary mismatch')
        prefixes = ['packages/mobile-app/ios/AglitAI/Images.xcassets/', 'packages/mobile-app/ios/AglitAI/SplashScreen.storyboard']
        inputs = {name: digest for name, digest in proof['files'].items() if any(name.startswith(p) for p in prefixes)}
        tracked = git('ls-tree', '-r', '--name-only', c['source'], '--', *[p.rstrip('/') for p in prefixes]).decode().splitlines()
        if not inputs or set(inputs) != set(tracked):
            raise ValueError('Compiled resource input closure differs')
        for name, digest in inputs.items():
            if sha(git('show', c['source'] + ':' + name)) != digest or sha((root / name).read_bytes()) != digest:
                raise ValueError('Compiled resources require unchanged frozen inputs: ' + name)
        output.mkdir(mode=0o700)
        files = {}
        for member in tar.getmembers():
            if not member.name.startswith(base):
                continue
            name = member.name[len(base):]
            selected = name in ['Assets.car', 'AppIcon60x60@2x.png', 'AppIcon76x76@2x~ipad.png'] or name.startswith('SplashScreen.storyboardc/')
            if not selected or member.isdir():
                continue
            if not member.isfile() or '..' in Path(name).parts or Path(name).is_absolute():
                raise ValueError('Unsafe compiled resource')
            data = read(member.name)
            target = output / name
            target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            target.write_bytes(data)
            files[name] = sha(data)
        if 'Assets.car' not in files or not any(p.startswith('SplashScreen.storyboardc/') for p in files):
            raise ValueError('Admitted compiled resources missing')
        icons = {k: info[k] for k in ['CFBundleIcons', 'CFBundleIcons~ipad']}
        manifest = {'version': 1, 'producerSource': proof['source'], 'archiveSha256': c['archiveSha256'], 'producerSdk': info.get('DTSDKBuild'), 'inputs': inputs, 'files': files, 'icons': icons}
        (output / 'manifest.json').write_text(json.dumps(manifest) + '\n')
        (output / 'manifest.json').chmod(0o600)
        print(json.dumps({'compiledResourceCache': str(output), 'files': len(files), 'inputs': len(inputs), 'nativeCodeReused': False}))


if __name__ == '__main__':
    main()
