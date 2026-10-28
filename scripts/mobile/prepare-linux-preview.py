#!/usr/bin/env python3
"""Stage a development-only Linux-enabled copy of the real Aglit mobile app.

The input app and its entitlements are preserved. This never publishes an IPA,
changes a release gate, or modifies the normal build product. Reconcile QEMU's
licenses/source-distribution before any production embedding.
"""
import argparse
import hashlib
from pathlib import Path
import plistlib
import stat
import subprocess
import zipfile

IPA_SHA256 = 'd547ceb6e5a4b5adc10b996a1952a16933a7f133da66a6d9113219a45d2c5fd8'
FRAMEWORKS = ['crypto.1.1', 'epoxy.0', 'ffi.8', 'gio-2.0.0', 'glib-2.0.0',
              'gmodule-2.0.0', 'gobject-2.0.0', 'gstapp-1.0.0', 'gstbase-1.0.0',
              'gstreamer-1.0.0', 'iconv.2', 'intl.8', 'jpeg.62', 'opus.0',
              'pixman-1.0', 'qemu-aarch64-softmmu', 'slirp.0', 'spice-server.1',
              'ssl.1.1', 'virglrenderer.1', 'vulkan.1', 'zstd.1']


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--app', type=Path, required=True)
    parser.add_argument('--utm-se-ipa', type=Path, required=True)
    parser.add_argument('--identity', required=True, help='Existing development signing identity on this VM')
    parser.add_argument('--keychain', type=Path, help='Existing keychain containing that identity')
    parser.add_argument('--output', type=Path, required=True, help='New, separate .app path')
    args = parser.parse_args()
    sign = ['codesign', '--force', '--sign', args.identity]
    if args.keychain:
        if not args.keychain.is_file():
            parser.error('The existing signing keychain is unavailable')
        sign += ['--keychain', str(args.keychain)]
    info = plistlib.loads((args.app / 'Info.plist').read_bytes())
    if info.get('CFBundleIdentifier') != 'ai.aglit.mobile' or args.output.exists() or args.output.suffix != '.app':
        parser.error('Expected the real Aglit mobile app and a new .app output path')
    profile = plistlib.loads(subprocess.check_output(['security', 'cms', '-D', '-i', str(args.app / 'embedded.mobileprovision')]))
    if profile.get('Entitlements', {}).get('get-task-allow') is not True:
        parser.error('Only an existing development provisioning profile may stage this preview')
    digest = hashlib.sha256()
    with args.utm_se_ipa.open('rb') as source:
        for chunk in iter(lambda: source.read(8 * 1024 * 1024), b''):
            digest.update(chunk)
    if digest.hexdigest() != IPA_SHA256:
        parser.error('The official pinned UTM SE 5.0.8 archive does not match')
    entitlements = subprocess.check_output(['codesign', '-d', '--entitlements', ':-', str(args.app)], stderr=subprocess.DEVNULL)
    plistlib.loads(entitlements)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    # Keep preview iterations cheap on the signing VM's APFS volume.
    subprocess.run(['cp', '-cR', str(args.app), str(args.output)], check=True)
    with zipfile.ZipFile(args.utm_se_ipa) as archive:
        for name in FRAMEWORKS:
            prefix = 'Payload/UTM SE.app/Frameworks/' + name + '.framework/'
            destination = args.output / 'Frameworks' / (name + '.framework')
            if destination.exists():
                raise RuntimeError('Refusing to replace an existing app framework: ' + name)
            members = [entry for entry in archive.infolist() if entry.filename.startswith(prefix)]
            if not members:
                raise RuntimeError('Missing pinned dependency: ' + name)
            for entry in members:
                relative = Path(entry.filename[len(prefix):])
                if relative.is_absolute() or '..' in relative.parts or stat.S_ISLNK(entry.external_attr >> 16):
                    raise RuntimeError('Unexpected framework archive path')
                target = destination / relative
                if entry.is_dir():
                    target.mkdir(parents=True, exist_ok=True)
                else:
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_bytes(archive.read(entry))
                    target.chmod((entry.external_attr >> 16) & 0o777 or 0o644)
            subprocess.run(sign + [str(destination)], check=True)
        (args.output / 'edk2-aarch64-code.fd').write_bytes(archive.read('Payload/UTM SE.app/qemu/edk2-aarch64-code.fd'))
    info['AGLIT_LINUX_PREVIEW'] = True
    (args.output / 'Info.plist').write_bytes(plistlib.dumps(info))
    receipt = args.output.parent / (args.output.stem + '-preview-entitlements.plist')
    receipt.write_bytes(entitlements)
    receipt.chmod(0o600)
    subprocess.run(sign + ['--entitlements', str(receipt), str(args.output)], check=True)
    subprocess.run(['codesign', '--verify', '--deep', '--strict', str(args.output)], check=True)
    print(str(args.output))


if __name__ == '__main__':
    main()
