"""Four fixed public source-role occurrences; never a member-wide exemption.

The scanner must supply immutable bytes of the *selected release's* Git blobs,
obtained through its existing trusted source/custody boundary. A claimed commit
or arbitrary caller-provided source is not source authority. No source command,
download, executable, payload scan, or filesystem lookup is performed here.

``Provenance(commit, source_blobs).prove(member, body, start, end, category,
platform)`` joins one original ASCII finding interval to an exact reviewed
compiled context and the exact authored source blob. The caller may classify
only that interval. All other bytes, encodings and occurrences remain subject
to the scanner. Member hashes may identify inputs but never exempt a bundle.

The two path-like intervals intentionally include syntax between templates or
logs. Their complete reviewed context is required; lowercase /users/ paths in
other contexts are not admitted. The email rules cover a synthetic Git author
and a reserved local fallback only, without changing their auth behavior.

These source-only rules do not establish artifact qualification. New source or
compiled contexts require an independently reviewed packet change. The two
bundled dotenv/ws findings need their separate locked public-module proof.

Contexts contain the fixed author object, query-email fallback, endpoint pair
or adjacent endpoint-log syntax. Unrelated minified aliases outside those
structures are excluded; identifiers are never normalized or wildcarded.
"""

import hashlib
import json
import pathlib
import re


_PACKET_SHA256 = 'd39ebc0bd1db50d7c832cff647e809e2a7aacac3bcb24ace3763ab1847aaddd5'
_ROLES = frozenset(('tool-git-author', 'reserved-websocket-fallback',
                    'telemetry-template-boundary', 'startup-log-template-boundary'))
_MAX_MEMBER_BYTES = 64 * 1024**2
_MAX_SOURCE_BYTES = 2 * 1024**2


def _sha(value):
    return hashlib.sha256(value).hexdigest()


def _closed(value, keys):
    return type(value) is dict and set(value) == set(keys)


def _unique_fields(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('Duplicate fixed source-role field')
        result[key] = value
    return result


def _packet():
    raw = pathlib.Path(__file__).with_name('public-owned-source-occurrences.json').read_bytes()
    if len(raw) > 16384 or _sha(raw) != _PACKET_SHA256:
        raise ValueError('Reviewed fixed source-role packet required')
    value = json.loads(raw, object_pairs_hook=_unique_fields)
    if (not _closed(value, ('kind', 'version', 'observationSource',
                           'sourceAlsoVerifiedAt', 'logicalMembers', 'rules'))
            or value['kind'] != 'aglit-public-owned-source-occurrences-v1'
            or value['version'] != 1 or len(value['rules']) != 4
            or {r['role'] for r in value['rules']} != _ROLES):
        raise ValueError('Closed fixed source-role packet required')
    for rule in value['rules']:
        if not _closed(rule, ('role', 'category', 'sourcePath', 'sourceBlobSha256',
                             'sourceLine', 'matchSha256', 'matchBytes', 'context',
                             'contextSha256', 'matchOffset')):
            raise ValueError('Closed fixed occurrence required')
        context = rule['context'].encode('utf-8')
        start, length = rule['matchOffset'], rule['matchBytes']
        if (not 0 < len(context) < 1024 or type(start) is not int
                or type(length) is not int or start <= 0 or length <= 0
                or start + length >= len(context)
                or _sha(context) != rule['contextSha256']
                or _sha(context[start:start + length]) != rule['matchSha256']):
            raise ValueError('Exact reviewed occurrence context required')
        rule['_contextBytes'] = context
    return value


def _member_matches(source_path, member, platform):
    if platform not in ('mac', 'win') or type(member) is not str:
        return False
    root = 'Contents/Resources/app.asar.unpacked/' if platform == 'mac' else 'resources/app.asar.unpacked/'
    if member == root + 'dist-electron/desktop-app/electron/main.js':
        return True
    prefix = 'packages/desktop-app/api/src/'
    if not source_path.startswith(prefix) or not source_path.endswith('.ts'):
        return False
    logical = 'dist-electron/desktop-app/api/src/' + source_path[len(prefix):-3] + '.js'
    return member in (logical, root + logical)


class Provenance:
    """Read-only projection from trusted release source to one finding span.

    ``source_blobs`` has only the four fixed source paths, with complete bytes
    read from the selected release's immutable Git tree. A changed blob disables
    its rule; a source literal found elsewhere cannot substitute for that blob.
    The scanner must establish commit/blob membership before constructing this.
    """

    def __init__(self, source_commit, source_blobs):
        self._packet = _packet()
        paths = {r['sourcePath'] for r in self._packet['rules']}
        if (type(source_commit) is not str
                or not re.fullmatch(r'[a-f0-9]{40}', source_commit)
                or type(source_blobs) is not dict or set(source_blobs) != paths
                or any(type(b) is not bytes or not 0 < len(b) <= _MAX_SOURCE_BYTES
                       for b in source_blobs.values())):
            raise ValueError('Trusted exact release source blobs required')
        self._source_commit = source_commit
        hashes = {p: _sha(b) for p, b in source_blobs.items()}
        self._rules = tuple(r for r in self._packet['rules']
                            if hashes[r['sourcePath']] == r['sourceBlobSha256'])

    def applies(self, member, platform):
        return any(_member_matches(rule['sourcePath'], member, platform) for rule in self._rules)

    def prove(self, member, body, start, end, category, platform):
        """Return only exact interval evidence, or None. Never scans/adopts bytes."""
        if (not self.applies(member, platform)
                or type(body) is not bytes or not 0 < len(body) <= _MAX_MEMBER_BYTES
                or type(start) is not int or type(end) is not int
                or not 0 <= start < end <= len(body)
                or category not in ('email-address', 'developer-profile')):
            return None
        match = body[start:end]
        if len(match) > 128:
            return None
        digest = _sha(match)
        for rule in self._rules:
            if (not _member_matches(rule['sourcePath'], member, platform)
                    or category != rule['category'] or end - start != rule['matchBytes']
                    or digest != rule['matchSha256']):
                continue
            context = rule['_contextBytes']
            context_start = start - rule['matchOffset']
            context_end = context_start + len(context)
            if (context_start < 0 or context_end > len(body)
                    or body[context_start:context_end] != context):
                continue
            return {
                'kind': 'aglit-public-owned-source-occurrence-v1',
                'role': rule['role'], 'sourceCommit': self._source_commit,
                'sourcePath': rule['sourcePath'],
                'sourceBlobSha256': rule['sourceBlobSha256'],
                'sourceLine': rule['sourceLine'], 'member': member,
                'offset': start, 'bytes': end - start, 'matchSha256': digest,
                'contextOffset': context_start, 'contextBytes': len(context),
                'contextSha256': rule['contextSha256'], 'platform': platform,
            }
        return None
