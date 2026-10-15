#!/usr/bin/env python3
"""Prepare a phone-only QA copy of a retained native archive. Never uploads."""
import fnmatch
from datetime import datetime, timezone
import hashlib
import importlib.util
import json
import os
from pathlib import Path, PurePosixPath
import plistlib
import posixpath
import shutil
import socket
import subprocess
import sys
import tarfile


def run(args, **kwargs):
    return subprocess.check_output(args, stderr=subprocess.PIPE, **kwargs)


def digest(file):
    h = hashlib.sha256()
    with file.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            h.update(block)
    return h.hexdigest()


def admits(value, rule):
    if isinstance(value, list):
        return all(any(admits(v, r) for r in (rule if isinstance(rule, list) else [rule])) for v in value)
    if isinstance(value, str) and isinstance(rule, str):
        return fnmatch.fnmatchcase(value, rule)
    return value == rule


def assert_build_lease():
    owner_pid = int(os.environ.get('AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID', '0'))
    lock_root = Path(os.environ.get('AGLIT_HEAVY_DEPLOY_LOCK_ROOT', str(Path.home() / '.aglit-ai/deploy/aglit-ai/.deploy-locks')))
    owner = json.loads((lock_root / 'build.lease/owner.json').read_text())
    pid = os.getpid()
    for _ in range(20):
        if pid == owner_pid and owner.get('pid') == owner_pid and owner.get('hostname') == socket.gethostname():
            return
        if pid <= 1:
            break
        pid = int(run(['ps', '-p', str(pid), '-o', 'ppid=']).strip())
    raise ValueError('Actual shared build lease required for phone preparation')


def main():
    if len(sys.argv) != 2:
        raise ValueError('Expected private physical QA configuration')
    config_file = Path(sys.argv[1])
    stat = config_file.lstat()
    if config_file.is_symlink() or stat.st_uid != os.getuid() or stat.st_mode & 0o077:
        raise ValueError('Physical QA configuration must be private')
    config = json.loads(config_file.read_text())
    source_root = Path(config['sourceRoot'])
    retained = Path(config['retainedCloud'])
    output = Path(config['output'])
    phone = config['udid']
    archive_file = retained / 'native-archive.tar.gz'
    store_ipa = Path(config['storeIpa'])
    if digest(archive_file) != config['archiveSha256'] or digest(store_ipa) != config['storeIpaSha256']:
        raise ValueError('Retained accepted artifacts changed')
    download = json.loads((retained / 'download.json').read_text())
    build = json.loads((retained / 'build.json').read_text())
    if download['sha256'] != config['archiveSha256'] or download['source'] != build['source']:
        raise ValueError('Retained archive receipt mismatch')
    registry = json.loads(run(['git', 'show', build['source'] + ':packages/public-api/src/worker/managed-device-registry.json'], cwd=source_root))
    device = next(d for d in registry if d['deviceId'] == config['deviceId'])
    if device['rolloutHostDns'] != config['originalHost'] or not any(p['udid'] == phone and p['bridgeUrl'] == config['bridgeUrl'] for p in device.get('iosDevices', [])):
        raise ValueError('Original phone host assignment changed')
    assert_build_lease()
    output.mkdir(mode=0o700)
    native = output / 'native'
    native.mkdir(mode=0o700)
    with tarfile.open(archive_file) as archive:
        for member in archive.getmembers():
            p = PurePosixPath(member.name)
            if p.is_absolute() or '..' in p.parts or not p.parts or p.parts[0] not in ('AglitAI.xcarchive', 'provenance.json') or member.islnk() or not (member.isfile() or member.isdir() or member.issym()):
                raise ValueError('Unsafe retained archive member')
            if member.issym():
                target = posixpath.normpath(posixpath.join(posixpath.dirname(member.name), member.linkname))
                if member.linkname.startswith('/') or not target.startswith('AglitAI.xcarchive/'):
                    raise ValueError('Unsafe retained archive link')
        archive.extractall(native, filter='data')
    proof = json.loads((native / 'provenance.json').read_text())
    app = native / 'AglitAI.xcarchive/Products/Applications/AglitAI.app'
    info = plistlib.loads((app / 'Info.plist').read_bytes())
    if proof['source'] != build['source'] or proof['version'] != build['version'] or str(proof['build']) != str(build['build']) or info['CFBundleIdentifier'] != 'ai.aglit.mobile' or info['CFBundleShortVersionString'] != proof['version'] or str(info['CFBundleVersion']) != str(proof['build']):
        raise ValueError('Retained native identity mismatch')
    if digest(app / info['CFBundleExecutable']) != proof['binarySha256'] or (app / '_CodeSignature').exists():
        raise ValueError('Original unsigned native binary admission failed')
    certificate = config['certificateSha1']
    identities = run(['security', 'find-identity', '-v', '-p', 'codesigning', config['keychain']]).decode()
    if certificate not in identities or 'Apple Distribution:' not in identities:
        raise ValueError('Existing local signer unavailable')
    # SSH sessions have separate keychain security sessions. Unlock inside the
    # signing operation; an unlock in a previous SSH command is insufficient.
    password = os.environ.pop('AGLIT_IOS_CODE_SIGN_KEYCHAIN_PASSWORD', None)
    if password:
        helper_path = source_root / 'scripts/deploy/managed-macos-unlock-keychains.py'
        frozen_helper = run(['git', 'show', proof['source'] + ':scripts/deploy/managed-macos-unlock-keychains.py'], cwd=source_root)
        if helper_path.is_symlink() or helper_path.read_bytes() != frozen_helper:
            raise ValueError('Frozen private keychain helper changed')
        spec = importlib.util.spec_from_file_location('managed_keychain_unlock', helper_path)
        helper = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(helper)
        # The existing bounded PTY helper supplies the secret at the native
        # prompt; never place it in command arguments or saved configuration.
        if not helper.unlock(config['keychain'], password):
            raise ValueError('Existing signing keychain could not be unlocked')
        del password
    prefix = proof['prefix'] + '.'
    targets = [
        ('ai.aglit.mobile.NotificationService', app / 'PlugIns/NotificationService.appex', 'NotificationService/NotificationService.entitlements'),
        ('ai.aglit.mobile.VoiceLiveActivity', app / 'PlugIns/VoiceLiveActivity.appex', 'VoiceLiveActivity/VoiceLiveActivity.entitlements'),
        ('ai.aglit.mobile', app, 'AglitAI/AglitAI.entitlements'),
    ]
    if {p.name for p in (app / 'PlugIns').iterdir()} != {'NotificationService.appex', 'VoiceLiveActivity.appex'}:
        raise ValueError('Unexpected retained app extension')
    entitlements = {}
    for bundle, target, relative in targets:
        profile_file = Path(config['profiles'][bundle])
        profile = plistlib.loads(run(['security', 'cms', '-D', '-i', str(profile_file)]))
        if profile['ExpirationDate'].replace(tzinfo=timezone.utc) <= datetime.now(timezone.utc):
            raise ValueError('Physical signing profile expired')
        allowed = profile['Entitlements']
        profile_certs = [hashlib.sha1(c).hexdigest().upper() for c in profile['DeveloperCertificates']]
        if phone not in profile.get('ProvisionedDevices', []) or certificate not in profile_certs or allowed.get('application-identifier') != prefix + bundle or allowed.get('get-task-allow') is not False:
            raise ValueError('Exact phone/profile/signer binding failed')
        if plistlib.loads((target / 'Info.plist').read_bytes())['CFBundleIdentifier'] != bundle:
            raise ValueError('Retained extension identity mismatch')
        source_path = 'packages/mobile-app/ios/' + relative
        source = run(['git', 'show', proof['source'] + ':' + source_path], cwd=source_root)
        if hashlib.sha256(source).hexdigest() != proof['files'].get(source_path):
            raise ValueError('Frozen entitlement input admission failed')
        e = plistlib.loads(source.replace(b'$(AppIdentifierPrefix)', prefix.encode()))
        e.update({'application-identifier': prefix + bundle, 'com.apple.developer.team-identifier': proof['prefix'], 'get-task-allow': False})
        rejected = [k for k, v in e.items() if k not in allowed or not admits(v, allowed[k])]
        if rejected:
            raise ValueError('Physical profile rejects ' + bundle + ': ' + ', '.join(rejected))
        if bundle == 'ai.aglit.mobile' and ('TAG' not in e.get('com.apple.developer.nfc.readersession.formats', []) or e.get('aps-environment') != 'production'):
            raise ValueError('NFC and notification entitlements must be preserved')
        shutil.copyfile(profile_file, target / 'embedded.mobileprovision')
        entitlements[bundle] = output / (bundle + '.entitlements.plist')
        entitlements[bundle].write_bytes(plistlib.dumps(e))

    def sign(target, entitlement=None):
        args = ['codesign', '--force', '--sign', certificate, '--keychain', config['keychain'], '--generate-entitlement-der']
        if entitlement:
            args += ['--entitlements', str(entitlement)]
        run(args + [str(target)])

    for directory, dirs, files in os.walk(app, topdown=False, followlinks=False):
        for name in files:
            p = Path(directory) / name
            if name.endswith('.dylib') and not p.is_symlink():
                sign(p)
        for name in dirs:
            p = Path(directory) / name
            if name.endswith('.framework') and not p.is_symlink():
                sign(p)
    for bundle, target, _ in targets:
        sign(target, entitlements[bundle])
    run(['codesign', '--verify', '--deep', '--strict', str(app)])
    signed = plistlib.loads(run(['codesign', '-d', '--entitlements', ':-', str(app)]))
    if 'TAG' not in signed.get('com.apple.developer.nfc.readersession.formats', []):
        raise ValueError('Signed NFC entitlement missing')
    if digest(archive_file) != config['archiveSha256'] or digest(store_ipa) != config['storeIpaSha256']:
        raise ValueError('Accepted artifacts changed during preparation')
    receipt = {'purpose': 'physical-device-qa-only', 'source': proof['source'], 'version': proof['version'], 'build': proof['build'], 'retainedArchiveSha256': config['archiveSha256'], 'originalStoreIpaUnchanged': True, 'app': str(app), 'signedNativeSha256': digest(app / info['CFBundleExecutable']), 'nfcTagEntitlementVerified': True, 'uploadAllowed': False}
    (output / 'physical-qa-prepared.json').write_text(json.dumps(receipt) + '\n')
    print(json.dumps(receipt))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(str(error), file=sys.stderr)
        if isinstance(error, subprocess.CalledProcessError) and error.stderr:
            print(error.stderr.decode(errors='replace')[-2000:], file=sys.stderr)
        sys.exit(1)
