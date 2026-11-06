#!/usr/bin/env python3
"""Qualify a built simulator client before login QA; does not establish UI acceptance."""
import argparse
import hashlib
import json
from pathlib import Path
import plistlib
import re
import struct


def inspect(app):
    app = app.resolve(strict=True)
    info = plistlib.loads((app / 'Info.plist').read_bytes())
    if info.get('DTPlatformName') != 'iphonesimulator':
        raise ValueError('Expected a simulator artifact; do not modify or re-sign a device build')
    name = info['CFBundleExecutable']
    if Path(name).name != name:
        raise ValueError('Invalid executable name')
    executable = app / name
    image = executable.read_bytes()
    if len(image) < 32 or struct.unpack_from('<I', image)[0] != 0xFEEDFACF:
        raise ValueError('Expected a native 64-bit simulator executable')
    sections = {}
    platform = None
    offset = 32
    for _ in range(struct.unpack_from('<I', image, 16)[0]):
        if offset + 8 > len(image):
            raise ValueError('Truncated Mach-O load command')
        command, size = struct.unpack_from('<II', image, offset)
        if size < 8 or offset + size > len(image):
            raise ValueError('Invalid Mach-O load command size')
        if command == 0x32:
            platform = struct.unpack_from('<I', image, offset + 8)[0]
        if command == 0x19:
            count = struct.unpack_from('<I', image, offset + 64)[0]
            for i in range(count):
                section = offset + 72 + 80 * i
                if section + 80 > offset + size:
                    raise ValueError('Invalid Mach-O section table')
                label, segment, _, length, start = struct.unpack_from('<16s16sQQI', image, section)
                if segment.rstrip(b'\0') == b'__TEXT' and label.rstrip(b'\0') in [b'__entitlements', b'__ents_der']:
                    if not length or start + length > len(image):
                        raise ValueError('Empty or truncated simulator entitlements')
                    sections[label.rstrip(b'\0').decode()] = image[start:start + length]
        offset += size
    if platform != 7:
        raise ValueError('Executable is not linked for the iOS Simulator platform')
    if set(sections) != {'__entitlements', '__ents_der'}:
        raise ValueError('Missing embedded simulator XML/DER entitlements; build with simulator signing enabled')
    entitlements = plistlib.loads(sections['__entitlements'].rstrip(b'\0'))
    identifier = entitlements.get('application-identifier', '')
    bundle = info['CFBundleIdentifier']
    if not isinstance(identifier, str) or not identifier.endswith('.' + bundle):
        raise ValueError('Simulator application identifier does not match the bundle')
    prefix = identifier[:-len(bundle)]
    if not re.fullmatch(r'[A-Z0-9]{10}\.', prefix):
        raise ValueError('Simulator application identifier has no valid team prefix')
    groups = entitlements.get('keychain-access-groups')
    if not isinstance(groups, list) or not groups or any(not isinstance(group, str) or not group.startswith(prefix) for group in groups):
        raise ValueError('Missing or mismatched simulator Keychain access groups')
    if identifier.encode() not in sections['__ents_der']:
        raise ValueError('Simulator DER entitlements omit the application identifier')
    return {'app': str(app), 'bundleId': bundle, 'applicationIdentifier': identifier,
            'keychainAccessGroups': groups, 'executableSha256': hashlib.sha256(image).hexdigest(),
            'simulatorEntitlementSections': True, 'installedLoginAcceptance': 'not verified by this guard'}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('app', type=Path)
    args = parser.parse_args()
    try:
        print(json.dumps(inspect(args.app), indent=2))
    except (ValueError, KeyError, OSError, struct.error) as error:
        parser.exit(1, str(error) + '\n')


if __name__ == '__main__':
    main()
