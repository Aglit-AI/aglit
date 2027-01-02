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
    'src/command-groups.cjs', 'src/setup-account.cjs', 'src/setup-readiness.cjs', 'src/ssh.cjs', 'src/ssh-proxy.cjs', 'src/environment.cjs', 'src/staging-directory.cjs', 'src/extract.cjs', 'src/installation.cjs', 'src/launcher.cjs', 'src/startup.cjs', 'src/model-connections.cjs', 'src/native-codex.cjs', 'src/native-codex-harness.cjs', 'src/mac-audio.cjs', 'src/runtime-download.cjs', 'src/ui.cjs',
    'src/update-channels.cjs', 'src/update-worker.cjs', 'src/updates.cjs', 'src/software-retention.cjs')}
# Source-aware publishers select one exact known inventory; arbitrary optional
# members or an incomplete native helper pair are never admitted.
_STARTUP = {'package/src/startup.cjs'}
_NATIVE = {'package/src/native-codex.cjs', 'package/src/native-codex-harness.cjs'}
_STAGING_RECOVERY = {'package/src/staging-host-recovery.cjs'}
_SCREEN_CONTROL = {'package/src/devices.cjs', 'package/src/screen-control.cjs',
                   'package/src/screen-control-identity.cjs'}
_MANAGEMENT = {'package/src/management.cjs'}
_LEGACY = MEMBERS - {'package/src/software-retention.cjs'}
_BASE = _LEGACY - _STARTUP - _NATIVE
_INSTALLERS = {'package/bin/install.sh', 'package/bin/install.ps1', 'package/src/npm-vendors.json'}
MEMBER_COHORTS = (_BASE, _BASE | _STARTUP, _LEGACY, MEMBERS, MEMBERS | _STAGING_RECOVERY,
                  MEMBERS | _STAGING_RECOVERY | _SCREEN_CONTROL,
                  MEMBERS | _STAGING_RECOVERY | _SCREEN_CONTROL | _MANAGEMENT)
_TEAM = {'package/src/setup-team.cjs'}
MEMBER_COHORTS += (MEMBER_COHORTS[-1] | _TEAM,)
_SERVER = {'package/src/server.cjs', 'package/src/server-profile-file.cjs', 'package/src/server-env.cjs', 'package/src/server-managed.cjs', 'package/src/server-tsidp.cjs'}
MEMBER_COHORTS += (MEMBER_COHORTS[-1] | _SERVER,)
_SETUP_REPAIR = {'package/src/setup-repair.cjs'}
MEMBER_COHORTS += (MEMBER_COHORTS[-2] | _SETUP_REPAIR, MEMBER_COHORTS[-1] | _SETUP_REPAIR)
MEMBER_COHORTS += (MEMBER_COHORTS[-1] | {'package/src/server-open-orange.cjs'},)
MEMBER_COHORTS += (MEMBER_COHORTS[-1] | {'package/src/server-topology.cjs'},)
MEMBER_COHORTS += (MEMBER_COHORTS[-1] | {'package/src/console-routes.generated.cjs'},)
MEMBER_COHORTS += (MEMBER_COHORTS[-1] | {'package/src/smb-project-mount.cjs', 'package/src/smb-project-login.exp'},)
MEMBER_COHORTS += (MEMBER_COHORTS[-1] | {'package/src/access-codes.cjs'},)
MEMBER_COHORTS += (MEMBER_COHORTS[-1] | {'package/src/chat-attention-wait.cjs'},)
MEMBER_COHORTS += (MEMBER_COHORTS[-1] | {'package/src/passwords.cjs'},)
MEMBER_COHORTS += (MEMBER_COHORTS[-1] | {'package/src/vm.cjs'},)
MEMBER_COHORTS += (MEMBER_COHORTS[-1] | {'package/src/forwarded-chat-message.cjs'},)
MEMBER_COHORTS += (MEMBER_COHORTS[-1] | {'package/src/windows-command-shims.cjs'},)
MEMBER_COHORTS += (MEMBER_COHORTS[-1] | {'package/src/linux-vm.py', 'package/src/linux-build.sh',
                                       'package/src/linux-prepare.sh'},)
# management.cjs and chat-attention-wait.cjs require the wait reconnect policy from this release on.
MEMBER_COHORTS += (MEMBER_COHORTS[-1] | {'package/src/wait-reconnect.cjs'},)
# installation.cjs requires src/startup-watchdog.cjs from this release on.
MEMBER_COHORTS += tuple(members | {'package/src/startup-watchdog.cjs'} for members in MEMBER_COHORTS)
# updates.cjs requires runtime preparation and update timing from this release on.
MEMBER_COHORTS += tuple(members | {'package/src/runtime-preparation.cjs', 'package/src/update-timing.cjs'} for members in MEMBER_COHORTS)
# aglit.cjs and aglit-mini-computer.cjs retire a mini computer a CLI install replaced.
MEMBER_COHORTS += tuple(members | {'package/src/superseded-mini-computer.cjs'} for members in MEMBER_COHORTS)
# aglit.cjs setup installs the coding-agent skill from this release on.
MEMBER_COHORTS += tuple(members | {'package/src/agent-skills.cjs', 'package/src/agent-skill.md'} for members in MEMBER_COHORTS)
MEMBER_COHORTS += tuple(members | _INSTALLERS for members in MEMBER_COHORTS)
MEMBER_COHORTS += tuple(members | {'package/LICENSE'} for members in MEMBER_COHORTS)
# aglit.cjs init records whether an AI coding agent ran setup through this module.
MEMBER_COHORTS += tuple(members | {'package/src/setup-source.cjs'} for members in MEMBER_COHORTS)
# The Apache-2.0 CLI ships its NOTICE next to LICENSE from this release on.
MEMBER_COHORTS += tuple(members | {'package/NOTICE'} for members in MEMBER_COHORTS if 'package/LICENSE' in members)

# The reviewed queue and destination receipt modules ship together.
MEMBER_COHORTS += tuple(members | {'package/src/task-placement.cjs', 'package/src/queue-import.cjs',
                                  'package/src/chat-receipts.cjs'} for members in MEMBER_COHORTS
                        if 'package/src/wait-reconnect.cjs' in members and 'package/NOTICE' in members)
# The management entry point requires these three modules together. Keep older releases verifiable.
MEMBER_COHORTS += tuple(members | {'package/src/swarm-report.cjs', 'package/src/chat-check.cjs',
                                  'package/src/task-workflow.cjs'} for members in MEMBER_COHORTS
                        if 'package/src/chat-receipts.cjs' in members)


MEMBER_COHORTS += tuple(members | {'package/src/task-template.cjs'} for members in MEMBER_COHORTS
                        if 'package/src/task-workflow.cjs' in members)


def identity(value):
    return (value.st_dev, value.st_ino, value.st_size, value.st_mtime_ns,
            value.st_ctime_ns, value.st_mode, value.st_nlink, value.st_uid, value.st_gid)


def unique_input(pairs):
    result = {}
    for key, value in pairs:
        scanner.need(key not in result, 'privacy-policy-required')
        result[key] = value
    return result


def main():
    scanner.need(len(sys.argv) == 2, 'arguments')
    raw_policy = sys.stdin.buffer.read(69633)
    scanner.need(0 < len(raw_policy) <= 69632, 'privacy-policy-required')
    request = json.loads(raw_policy, object_pairs_hook=unique_input)
    scanner.need(type(request) is dict, 'privacy-policy-required')
    members = MEMBERS
    if 'privacyPolicy' in request or 'cliMembers' in request or request.get('kind') == 'aglit-cli-scan-input-v1':
        scanner.need(set(request) == {'kind', 'privacyPolicy', 'cliMembers'} and
                     request['kind'] == 'aglit-cli-scan-input-v1' and
                     type(request['privacyPolicy']) is dict and type(request['cliMembers']) is list and
                     len(request['cliMembers']) <= max(map(len, MEMBER_COHORTS)) and
                     all(type(name) is str for name in request['cliMembers']), 'npm-source-inventory')
        names = request['cliMembers']
        scanner.need(any(names == sorted(cohort) for cohort in MEMBER_COHORTS), 'npm-source-inventory')
        members = set(names)
        policy = request['privacyPolicy']
        scanner.need(0 < len(json.dumps(policy, ensure_ascii=False, separators=(',', ':')).encode('utf8')) <= 65536,
                     'privacy-policy-required')
    else:
        scanner.need(len(raw_policy) <= 65536, 'privacy-policy-required')
        policy = request
    scanner.configure_privacy(policy)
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
        scanner.need(len(entries) == len(members) and {m.name for m in entries} == members,
                     'npm-member-inventory')
        for member in entries:
            scanner.need(member.isfile() and not member.pax_headers and not member.linkname
                         and member.uname in ('', 'root') and member.gname in ('', 'root')
                         and member.uid == 0 and member.gid == 0 and 0 < member.size <= 1024**2,
                         'npm-member-metadata')
            scanner.public_path(member.name)
            content = archive.extractfile(member).read()
            public_ranges.extend((member.offset_data + start, member.offset_data + stop)
                                 for start, stop in scanner.cli_public_contact_ranges(
                                     member.name.removeprefix('package/'), content))
            text = content.decode('utf8', 'strict')
            scanner.need(not any(ord(c) < 32 and c not in '\n\r\t' for c in text),
                         'npm-text-member-required')
        manifest = json.loads(archive.extractfile('package/package.json').read())
        scanner.need(manifest.get('name') == '@aglit-ai/cli'
                     and re.fullmatch(r'\d+\.\d+\.\d+(?:-staging\.[a-f0-9]{12}(?:\.(?:darwin-arm64|win32-x64|0|[1-9]\d{0,2}))?|-production\.[a-f0-9]{12}\.(?:darwin-arm64|win32-x64|darwin-x64|linux-arm64|linux-x64))?', manifest.get('version', ''))
                     and not any(key.startswith('_') for key in manifest)
                     and not any(key in manifest for key in ('scripts', 'author', 'contributors', 'maintainers')),
                     'npm-public-manifest')
        scanner.need(manifest.get('license') in (None, 'SEE LICENSE IN LICENSE', 'Apache-2.0'),
                     'npm-license-unknown')
        scanner.need(manifest.get('license') is None or
                     'package/LICENSE' in members, 'npm-license-missing')
        if _INSTALLERS <= members:
            scanner.need(manifest.get('aglitCliVendorBundle') == 1, 'npm-vendor-metadata')
            source = Path(__file__).with_name('customer-cli-bootstrap-vendors.json')
            pins = json.loads(source.read_text(encoding='utf8'))['packages']
            vendors = json.loads(archive.extractfile('package/src/npm-vendors.json').read(), object_pairs_hook=unique_input)
            scanner.need(type(vendors) is dict and set(vendors) == set(pins) - {'npm'}, 'npm-vendor-inventory')
            for name, vendor in vendors.items():
                scanner.need(type(vendor) is dict and set(vendor) == {'version', 'integrity', 'archive'} and
                             {key: vendor[key] for key in ('version', 'integrity')} == pins[name], 'npm-vendor-identity')
                vendor_bytes = base64.b64decode(vendor['archive'], validate=True)
                digest = 'sha512-' + base64.b64encode(hashlib.sha512(vendor_bytes).digest()).decode()
                scanner.need(digest == pins[name]['integrity'], 'npm-vendor-integrity')
        else:
            scanner.need('aglitCliVendorBundle' not in manifest, 'npm-vendor-inventory')
        target = re.search(r'-staging\.[a-f0-9]{12}\.(darwin-arm64|win32-x64)$', manifest['version'])
        staging_only = '-staging.' in manifest['version'] and 'aglit-staging' in manifest.get('bin', {})
        if staging_only:
            pins = manifest.get('aglitDesktopRuntimeEnvironments', {})
            if target:
                keys = {target[1]}
                os_name, architecture = target[1].split('-')
                systems, architectures = [os_name], [architecture]
            else:
                keys = {'darwin-arm64', 'win32-x64'}
                systems, architectures = ['darwin', 'win32'], ['arm64', 'x64']
            scanner.need(manifest.get('bin') == {'aglit-staging': 'bin/aglit.cjs'}
                         and manifest.get('os') == systems and manifest.get('cpu') == architectures
                         and 'aglitDesktopRuntimeVersions' not in manifest
                         and type(manifest.get('aglitDesktopRuntimeEnvironmentsVersion')) is int
                         and manifest['aglitDesktopRuntimeEnvironmentsVersion'] == 1
                         and type(pins) is dict and set(pins) == {'staging'}
                         and type(pins['staging']) is dict and set(pins['staging']) == keys,
                         'npm-staging-only-runtime-binding')
            versions = [re.fullmatch(r'(\d+\.\d+\.\d+)-runtime\.' + re.escape(key) + r'\.environment-staging', pins['staging'][key])
                        if type(pins['staging'][key]) is str else None for key in sorted(keys)]
            # The publisher qualifies each coordinate. Platform advances may
            # retain the other platform's exact current staging release.
            scanner.need(all(versions), 'npm-staging-only-runtime-coordinates')
        if re.search(r'-staging\.[a-f0-9]{12}\.\d+$', manifest['version']):
            keys = {'darwin-arm64', 'win32-x64'}
            scanner.need(manifest.get('os') == ['darwin', 'win32'] and manifest.get('cpu') == ['arm64', 'x64']
                         and (staging_only or set(manifest.get('aglitDesktopRuntimeVersions', {})) == keys)
                         and manifest.get('aglitDesktopRuntimeEnvironmentsVersion') == 1
                         and set(manifest.get('aglitDesktopRuntimeEnvironments', {}).get('staging', {})) == keys,
                         'npm-shared-staging-iteration-binding')
        if target and not staging_only:
            os_name, architecture = target[1].split('-')
            scanner.need(manifest.get('os') == [os_name] and manifest.get('cpu') == [architecture]
                         and type(manifest.get('aglitDesktopRuntimeVersions')) is dict
                         and set(manifest['aglitDesktopRuntimeVersions']) == {target[1]},
                         'npm-staging-platform-binding')
        if re.fullmatch(r'\d+\.\d+\.\d+', manifest['version']) and 'aglitDesktopRuntimeVersions' in manifest:
            # The shared production CLI pins exactly the platforms it installs on.
            pins = manifest['aglitDesktopRuntimeVersions']
            keys = [os_name + '-' + architecture for os_name, architecture in zip(manifest.get('os') or [], manifest.get('cpu') or [])]
            scanner.need(type(pins) is dict and len(keys) == len(manifest.get('os') or []) == len(manifest.get('cpu') or []) >= 1
                         and set(keys) <= {'darwin-arm64', 'win32-x64'} and set(pins) == set(keys)
                         and all(type(pins[key]) is str and re.fullmatch(r'\d+\.\d+\.\d+-runtime\.' + re.escape(key), pins[key]) for key in keys)
                         and 'aglitDesktopRuntimeEnvironments' not in manifest,
                         'npm-shared-production-binding')
        production = re.search(r'-production\.[a-f0-9]{12}\.(darwin-arm64|win32-x64|darwin-x64|linux-arm64|linux-x64)$', manifest['version'])
        if production:
            # One platform's production CLI carries only that platform's production runtime.
            key = production[1]
            os_name, architecture = key.split('-')
            pins = manifest.get('aglitDesktopRuntimeVersions')
            scanner.need(manifest.get('bin') == {'aglit': 'bin/aglit.cjs'}
                         and manifest.get('os') == [os_name] and manifest.get('cpu') == [architecture]
                         and type(pins) is dict and set(pins) == {key} and type(pins[key]) is str
                         and re.fullmatch(r'\d+\.\d+\.\d+-runtime\.' + re.escape(key), pins[key])
                         and 'aglitDesktopRuntimeEnvironments' not in manifest,
                         'npm-production-platform-binding')
        end = max(m.offset_data + (m.size + 511) // 512 * 512 for m in entries)
        scanner.need(len(raw) - end >= 1024 and not any(raw[end:]), 'npm-tar-trailing-data')
    normalized = raw.decode('utf8', 'replace').casefold().encode('utf8')
    scanner.need(not any(literal in normalized for literal in scanner.PRIVATE_LITERALS), 'private-identity')
    scanner.scan_stream(io.BytesIO(raw), len(raw), public_ranges=public_ranges)
    scanner.need(identity(file.lstat()) == identity(before), 'npm-archive-changed')
    print(json.dumps({'kind': 'aglit-npm-release-privacy-v1', 'name': manifest['name'],
                      'version': manifest['version'], 'sha256': hashlib.sha256(data).hexdigest(),
                      'integrity': 'sha512-' + base64.b64encode(hashlib.sha512(data).digest()).decode(),
                      'members': sorted(members)}, separators=(',', ':')))


if __name__ == '__main__':
    try:
        main()
    except scanner.Rejected as error:
        print('npm release privacy rejected: ' + str(error), file=sys.stderr)
        sys.exit(1)
    except Exception:
        print('npm release privacy rejected: inspection-incomplete', file=sys.stderr)
        sys.exit(1)
