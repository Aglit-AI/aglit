#!/usr/bin/env python3
"""Exercise the real inspector against held public inputs; never execute the helper."""
import hashlib
import base64
import importlib.util
import io
import json
from pathlib import Path
import struct
import sys

root = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('oauth_privacy_scanner', root / 'scripts/deploy/scan-github-release.py')
scanner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(scanner)
proof = scanner.oauth_proxy()
source = sys.argv[1]
vendor = Path(sys.argv[2]).read_bytes()
signed = Path(sys.argv[3]).read_bytes()
license_body = Path(sys.argv[4]).read_bytes()
contract = (root / proof.SOURCE_PATHS[0]).read_bytes()
scanner.TARGET_PLATFORM = 'mac'
scanner.SOURCE_COMMIT = source
scanner.OAUTH_PROXY_SOURCE_BLOBS = {proof.SOURCE_PATHS[0]: contract}
name = 'Aglit AI.app/' + proof.ROOT + 'cli-proxy-api'
results = []


def reject(label, callback, reason=None):
    try:
        callback()
    except Exception as error:
        if reason is not None and str(error) != reason:
            raise AssertionError(label + ': unexpected rejection category') from error
        results.append({'case': label, 'rejected': str(error)})
        return
    raise AssertionError(label + ': unexpectedly admitted')


def inspect(body, member=name):
    return scanner.inspect_entry(member, io.BytesIO(body), len(body), 0)


# Pre-feature releases have no OAuth contract; that optional envelope must not
# grant public admission to a helper, nor reject unrelated old packages.
envelope = {'kind': 'aglit-release-inspection-sources-v2', 'sourceCommit': source,
            'lock': 'eA==', 'builderPatch': None,
            'owned': {path: 'eA==' for path in scanner.owned_source_paths()}}
assert proof.SOURCE_PATHS[0] not in scanner.read_source_input(json.dumps(envelope).encode(), source)[2]
envelope['owned'][proof.SOURCE_PATHS[0]] = base64.b64encode(contract).decode()
assert scanner.read_source_input(json.dumps(envelope).encode(), source)[2][proof.SOURCE_PATHS[0]] == contract
envelope['owned']['unrecognized/source.cjs'] = 'eA=='
reject('unknown-source-envelope', lambda: scanner.read_source_input(json.dumps(envelope).encode(), source), 'source-blob-proof')
results.append({'case': 'pre-feature-and-current-source-envelopes', 'admitted': True})


# The same unchanged native payload previously failed its ordinary private scan.
reject('original-private-scan-reproduces', lambda: scanner.scan_stream(io.BytesIO(signed), len(signed)), 'email-address')
for label, body in [('immutable-upstream', vendor), ('held-publisher-signed', signed)]:
    digest = inspect(body)
    assert digest == hashlib.sha256(body).hexdigest()
    prefix = scanner.PUBLIC_BYTE_PREFIXES[(name, len(body), digest)]
    assert prefix == (len(vendor) if label == 'immutable-upstream' else proof.PREFIX_BYTES)
    results.append({'case': label, 'admittedPrefixBytes': prefix})
assert inspect(license_body, 'Aglit AI.app/' + proof.ROOT + 'LICENSE') == hashlib.sha256(license_body).hexdigest()
results.append({'case': 'exact-license', 'admitted': True})

for label, offset in [('header-tamper', 24), ('program-tamper', 4096)]:
    body = bytearray(signed)
    body[offset] ^= 1
    reject(label, lambda body=body: inspect(bytes(body)), 'public-oauth-proxy-proof-unavailable')
reject('renamed-binary', lambda: inspect(signed, name + '-renamed'), 'email-address')
reject('license-tamper', lambda: inspect(license_body + b' altered', 'Aglit AI.app/' + proof.ROOT + 'LICENSE'),
       'public-oauth-proxy-proof-unavailable')
for label, suffix in [('appended-zero', b'\0' * 16), ('appended-private', b' fixture@example.invalid ')]:
    body = bytearray(signed + suffix)
    cursor = 32
    for _ in range(struct.unpack_from('<I', body, 16)[0]):
        command, size = struct.unpack_from('<II', body, cursor)
        if command == 0x1d:
            struct.pack_into('<I', body, cursor + 12, len(body) - proof.PREFIX_BYTES)
        if command == 0x19 and body[cursor + 8:cursor + 24] == b'__LINKEDIT' + b'\0' * 6:
            file_bytes = len(body) - 65142784
            struct.pack_into('<Q', body, cursor + 32, ((file_bytes + 16383) // 16384) * 16384)
            struct.pack_into('<Q', body, cursor + 48, file_bytes)
        cursor += size
    reject(label + '-with-adjusted-sizes', lambda body=body: inspect(bytes(body)),
           'public-oauth-proxy-proof-unavailable')
held = scanner.OAUTH_PROXY_SOURCE_BLOBS
for label, blobs in [('missing-source-proof', None), ('changed-contract', {proof.SOURCE_PATHS[0]: contract + b' changed'})]:
    scanner.OAUTH_PROXY_SOURCE_BLOBS = blobs
    reject(label, lambda: inspect(signed), 'public-oauth-proxy-proof-unavailable')
scanner.OAUTH_PROXY_SOURCE_BLOBS = held

# Insert synthetic fixtures inside a structurally valid CMS slot. The public
# prefix proof still succeeds, so rejection proves mutable bytes remain scanned.
blob = signed[proof.PREFIX_BYTES:]
_, _, slots = struct.unpack_from('>III', blob)
cms = None
for index in range(slots):
    _, start = struct.unpack_from('>II', blob, 12 + index * 8)
    magic, length = struct.unpack_from('>II', blob, start)
    if magic == 0xfade0b01 and length > 256:
        cms = proof.PREFIX_BYTES + start + 16
assert cms is not None
fixtures = {
    'email-address': b' release-fixture@example.invalid ',
    'private-key': b' -----BEGIN PRIVATE KEY----- ',
    'access-token': b' ghp_' + b'x' * 40 + b' ',
    'credential-url': b' https://fixture:fixture@example.invalid/ ',
    'private-network': b' fixture.tailfixture.ts.net ',
    'developer-profile': b' /Users/fixture/private/ ',
}
for category, literal in fixtures.items():
    body = bytearray(signed)
    body[cms:cms + len(literal)] = literal
    if category == 'credential-url':
        # The embedded host itself is also an email-shaped private value.
        expected = 'email-address'
    else:
        expected = category
    reject('mutable-signature-' + category, lambda body=body: inspect(bytes(body)), expected)

assert proof.applies(name, 'win') is False
assert proof.applies(name + '-renamed', 'mac') is False
print(json.dumps({'kind': 'aglit-oauth-proxy-public-admission-check-v1', 'source': source,
                  'vendorSha256': hashlib.sha256(vendor).hexdigest(),
                  'signedSha256': hashlib.sha256(signed).hexdigest(), 'cases': results}, separators=(',', ':')))
