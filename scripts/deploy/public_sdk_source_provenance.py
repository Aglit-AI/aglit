"""Public SDK occurrences bound to exact release Git source bytes.

This does not admit a file or an email domain. The scanner continues inspecting
all original bytes except an individually proved occurrence's exact span.
"""
import hashlib
import json
from pathlib import Path
import re

SOURCE_PATHS = (
    'packages/sdk/LICENSE',
    'packages/sdk/package.json',
    'packages/sdk/ruby/aglit-ai-sdk-ruby.gemspec',
    'packages/sdk/scripts/publish-go.js',
    'packages/sdk/scripts/deploy.js',
)
_MEMBERS = {
    'resources/app.asar.unpacked/node_modules/@aglit-ai/sdk/LICENSE': SOURCE_PATHS[0],
    'resources/app.asar.unpacked/node_modules/@aglit-ai/sdk/package.json': SOURCE_PATHS[1],
    'resources/app.asar.unpacked/node_modules/@aglit-ai/sdk/ruby/aglit-ai-sdk-ruby.gemspec': SOURCE_PATHS[2],
    'resources/app.asar.unpacked/node_modules/@aglit-ai/sdk/scripts/publish-go.js': SOURCE_PATHS[3],
    'resources/app.asar.unpacked/node_modules/@aglit-ai/sdk/scripts/deploy.js': SOURCE_PATHS[4],
}
_ROLE_SOURCE = {
    'sdk-commercial-license-contact': SOURCE_PATHS[0],
    'sdk-license-question-contact': SOURCE_PATHS[0],
    'sdk-package-author-contact': SOURCE_PATHS[1],
    'sdk-ruby-author-contact': SOURCE_PATHS[2],
    'sdk-go-publish-public-ssh': SOURCE_PATHS[3],
    'sdk-npm-company-publisher-identity': SOURCE_PATHS[4],
}
_PACKET_SHA256 = '3cdaf3d48ce1ca97ce1fe23f687bd22307252cc931f668a3120807ac3f7b2e1d'
# Upper bound on each reviewed SDK source file. It was pinned at deploy.js's
# size (14789) when the proof was written, so normal growth of that file failed
# every Windows release scan. Exact-blob equality and the per-role rules still
# decide admission; this only bounds what is read.
_MAX_BYTES = 65536
_MESSAGE = 'public-sdk-source-proof-unavailable'
# Reviewed SDK licenses as (bytes, sha256): the Aglit License from 50ed14f4376a,
# whose sales notice is public, and the Apache License 2.0 text from apache.org
# that replaced it (no addresses). A license must match the exact release Git
# blob before its address is masked.
_REVIEWED_LICENSES = (
    (6932, '04ff615ac5457e2851a14d578e371f6f1b0194aeea69209812b9e2ca00e2a698'),
    (11358, 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30'),
)
_LICENSE_NOTICE = b'For licensing, contact sales@aglit.ai.'


class ProofUnavailable(Exception):
    """The trusted source or fixed proof policy cannot be established."""


def _need(value):
    if not value:
        raise ProofUnavailable(_MESSAGE)


def _sha(value):
    return hashlib.sha256(value).hexdigest()


def _unique(pairs):
    value = {}
    for key, item in pairs:
        _need(key not in value)
        value[key] = item
    return value


def _packet():
    try:
        with Path(__file__).with_name('public-sdk-source-provenance.json').open('rb') as stream:
            raw = stream.read(16385)
        _need(0 < len(raw) <= 16384 and _sha(raw) == _PACKET_SHA256)
        value = json.loads(raw, object_pairs_hook=_unique)
        _need(type(value) is dict and set(value) == {'kind', 'rules'} and
              value['kind'] == 'aglit-public-sdk-source-provenance-v1' and
              type(value['rules']) is list and len(value['rules']) == len(_ROLE_SOURCE))
        roles, rows = set(), []
        for row in value['rules']:
            _need(type(row) is dict and set(row) == {
                'role', 'sourcePath', 'context', 'contextSha256',
                'matchOffset', 'matchBytes', 'matchSha256'})
            role = row['role']
            _need(type(role) is str and role in _ROLE_SOURCE and role not in roles and
                  row['sourcePath'] == _ROLE_SOURCE[role] and type(row['context']) is str)
            roles.add(role)
            context = row['context'].encode('utf-8')
            start, size = row['matchOffset'], row['matchBytes']
            _need(0 < len(context) <= 1024 and _sha(context) == row['contextSha256'] and
                  type(start) is int and type(size) is int and
                  0 < start < start + size <= len(context) and 0 < size <= 128 and
                  _sha(context[start:start + size]) == row['matchSha256'])
            rows.append((role, row['sourcePath'], context, start, size))
        _need(roles == set(_ROLE_SOURCE))
        return tuple(rows)
    except ProofUnavailable:
        raise
    except Exception:
        raise ProofUnavailable(_MESSAGE) from None


def applies(name, platform):
    return platform == 'win' and type(name) is str and name in _MEMBERS


def reviewed_license(body):
    return (len(body), _sha(body)) in _REVIEWED_LICENSES


def reviewed_license_contact(body, start, end):
    if not reviewed_license(body) or body.count(_LICENSE_NOTICE) != 1:
        return False
    at = body.index(_LICENSE_NOTICE) + len(b'For licensing, contact ')
    return start == at and end == at + len(b'sales@aglit.ai')


def prove(name, category, data, start, end, source_commit, source_blobs, platform):
    """Return one fixed role, or None for an unproved original finding.

    Call on original bytes before decoded privacy views. No caller-selected
    source, member prefix, compiled variant or transformed file is admitted.
    """
    if not applies(name, platform) or category != 'email-address':
        return None
    _need(type(source_commit) is str and re.fullmatch('[a-f0-9]{40}', source_commit) and
          type(source_blobs) is dict and set(source_blobs) == set(SOURCE_PATHS) and
          all(type(body) is bytes and 0 < len(body) <= _MAX_BYTES
              for body in source_blobs.values()))
    rules = _packet()
    if (type(data) is not bytes or not 0 < len(data) <= _MAX_BYTES or
            type(start) is not int or type(end) is not int or
            not 0 <= start < end <= len(data)):
        return None
    source_path = _MEMBERS[name]
    original = source_blobs[source_path]
    if data != original:
        return None
    if source_path == SOURCE_PATHS[0] and reviewed_license_contact(original, start, end):
        return 'sdk-reviewed-license-sales-contact'
    for role, rule_source, context, offset, size in rules:
        if rule_source != source_path or original.count(context) != 1:
            continue
        at = original.index(context) + offset
        if start == at and end == at + size:
            return role
    return None
