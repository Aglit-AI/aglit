"""Fixed public technical expressions; classify original finding spans only.

The parent must obtain complete source blobs from the exact release Git tree.
Both a reviewed authored expression and its complete reviewed compiled context
are required. Unrelated source changes do not invalidate the same expression;
changed expressions reject. Whole source/member hashes are recorded, never used
as a blanket exemption. No caller source path, URL, domain rule or wildcard is
accepted, and no private email, file URI or encoded suffix is admitted.
"""
import hashlib
import json
import pathlib
import re

_PACKET_SHA256 = 'cf0252f372d5e8ec8a1125d9ea2bd095d7811e4fa15ae94c16587995e64493ba'
SOURCE_PATHS = ('packages/desktop-app/api/src/middleware/remote-api-access-security-middleware.ts', 'packages/desktop-app/api/src/remote-access-server.ts', 'packages/desktop-app/api/src/routers/workspaces-router.ts', 'packages/desktop-app/api/src/services/chat/invitation-email-sender.ts', 'packages/desktop-app/api/src/services/core/auto-updater-service.ts', 'packages/desktop-app/api/src/services/core/telemetry-proxy-service.ts', 'packages/desktop-app/api/src/services/provider/model-proxy-token.ts', 'packages/desktop-app/api/src/services/task/task-email-relay-service.ts', 'packages/desktop-app/api/src/services/tool/shared/tool-git.ts', 'packages/desktop-app/electron/main.ts', 'packages/public-api/src/worker/team-access-catalog-shared.ts', 'packages/types/schema/api.openapi.yaml', 'packages/types/src/i18n/translations/en.ts', 'packages/types/src/social-links.ts')
_ROLES = frozenset(('tool-git-author', 'reserved-websocket-fallback', 'telemetry-template-boundary', 'startup-log-template-boundary', 'schema-sender-email-pattern-example', 'schema-recipient-email-pattern-example', 'checkout-email-placeholder', 'public-support-question', 'public-support-billing', 'public-support-seat-upgrade', 'public-support-subscription-status', 'public-support-plan-change', 'public-tiktok-link', 'inline-message-content-id', 'synthetic-intro-message-id', 'public-github-ssh-host', 'default-local-user-sentinel', 'worker-api-key-identity-sentinel', 'gmail-send-as-endpoint', 'gmail-send-endpoint', 'local-provider-models-get-route', 'local-computer-metrics-get-route', 'legacy-release-api-path-check', 'runtime-manager-alias-template'))


def _sha(value):
    return hashlib.sha256(value).hexdigest()


def _unique(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('Duplicate technical proof field')
        result[key] = value
    return result


def _packet():
    raw = pathlib.Path(__file__).with_name('public-technical-literal-provenance.json').read_bytes()
    if not 0 < len(raw) <= 32768 or _sha(raw) != _PACKET_SHA256:
        raise ValueError('Reviewed technical proof packet required')
    packet = json.loads(raw, object_pairs_hook=_unique)
    if (type(packet) is not dict or set(packet) != {'kind', 'rules'}
            or packet['kind'] != 'aglit-public-technical-literal-provenance-v1'
            or type(packet['rules']) is not list or len(packet['rules']) != len(_ROLES)
            or {r['role'] for r in packet['rules']} != _ROLES):
        raise ValueError('Closed technical proof packet required')
    for rule in packet['rules']:
        if (set(rule) != {'role', 'category', 'sourcePath', 'sourceSnippet',
                         'sourceSnippetSha256', 'context', 'contextSha256',
                         'matchOffset', 'matchBytes', 'matchSha256'}
                or rule['sourcePath'] not in SOURCE_PATHS
                or rule['category'] not in ('email-address', 'developer-profile')):
            raise ValueError('Fixed technical proof rule required')
        snippet, context = rule['sourceSnippet'].encode(), rule['context'].encode()
        start, length = rule['matchOffset'], rule['matchBytes']
        if (not 0 < len(snippet) <= 4096 or not 0 < len(context) <= 1024
                or _sha(snippet) != rule['sourceSnippetSha256']
                or _sha(context) != rule['contextSha256']
                or type(start) is not int or type(length) is not int
                or not 0 < length <= 128 or not 0 < start < start + length < len(context)
                or _sha(context[start:start + length]) != rule['matchSha256']):
            raise ValueError('Exact technical proof bytes required')
        rule['_snippet'], rule['_context'] = snippet, context
    return packet['rules']


def _member_matches(source_path, member, platform):
    if platform not in ('mac', 'win') or type(member) is not str:
        return False
    root = 'Contents/Resources/app.asar.unpacked/' if platform == 'mac' else 'resources/app.asar.unpacked/'
    if member == root + 'dist-electron/desktop-app/electron/main.js':
        return True
    if source_path == 'packages/public-api/src/worker/team-access-catalog-shared.ts':
        logical = 'dist-electron/public-api/src/worker/team-access-catalog.js'
        return member in (logical, root + logical)
    prefix = 'packages/desktop-app/api/src/'
    if not source_path.startswith(prefix) or not source_path.endswith('.ts'):
        return False
    logical = 'dist-electron/desktop-app/api/src/' + source_path[len(prefix):-3] + '.js'
    return member in (logical, root + logical)


class Provenance:
    def __init__(self, source, blobs):
        if (type(source) is not str or not re.fullmatch('[a-f0-9]{40}', source)
                or type(blobs) is not dict or set(blobs) != set(SOURCE_PATHS)
                or any(type(body) is not bytes or not 0 < len(body) <= 2 * 1024**2
                       for body in blobs.values())):
            raise ValueError('Exact immutable release source blobs required')
        self._source = source
        self._hashes = {name: _sha(body) for name, body in blobs.items()}
        self._rules = tuple(rule for rule in _packet()
                            if rule['_snippet'] in blobs[rule['sourcePath']])

    def applies(self, member, platform):
        return any(_member_matches(rule['sourcePath'], member, platform) for rule in self._rules)

    def prove(self, member, body, start, end, category, platform):
        if (not self.applies(member, platform)
                or type(body) is not bytes or not 0 < len(body) <= 64 * 1024**2
                or type(start) is not int or type(end) is not int
                or not 0 <= start < end <= len(body)
                or category not in ('email-address', 'developer-profile')):
            return None
        digest = _sha(body[start:end])
        for rule in self._rules:
            if (not _member_matches(rule['sourcePath'], member, platform)
                    or rule['category'] != category or rule['matchBytes'] != end - start
                    or rule['matchSha256'] != digest):
                continue
            at = start - rule['matchOffset']
            if at < 0 or body[at:at + len(rule['_context'])] != rule['_context']:
                continue
            return {'role': rule['role'], 'sourceCommit': self._source,
                    'sourcePath': rule['sourcePath'],
                    'sourceBlobSha256': self._hashes[rule['sourcePath']],
                    'sourceExpressionSha256': rule['sourceSnippetSha256'],
                    'contextSha256': rule['contextSha256'],
                    'matchSha256': digest, 'start': start, 'end': end}
        return None
