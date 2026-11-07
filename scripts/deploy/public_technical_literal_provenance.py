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

_PACKET_SHA256 = 'cae9ada4d4a22928aa2ca1a82651ca975409418456e7ca62970bb073d0443e6e'
SOURCE_PATHS = ('packages/desktop-app/api/src/middleware/remote-api-access-security-middleware.ts', 'packages/desktop-app/api/src/remote-access-server.ts', 'packages/desktop-app/api/src/services/chat/invitation-email-sender.ts', 'packages/desktop-app/api/src/services/core/auto-updater-service.ts', 'packages/desktop-app/api/src/services/core/telemetry-proxy-service.ts', 'packages/desktop-app/api/src/services/task/task-email-relay-service.ts', 'packages/desktop-app/api/src/services/tool/shared/tool-git.ts', 'packages/desktop-app/electron/main.ts', 'packages/public-api/src/worker/team-access-catalog-shared.ts', 'packages/types/schema/api.openapi.yaml', 'packages/types/schema/runtime-api.openapi.yaml', 'packages/types/src/i18n/translations/en.ts', 'packages/types/src/social-links.ts', 'packages/pipeline-app/src/pipeline-controller-manifest.cjs', 'packages/pipeline-app/src/pipeline-controller-source.cjs', 'packages/host-app/electron/customer-mac-vendor-consumer.ts', 'scripts/deploy/npm-runtime-readiness.cjs')
# Removed source paths grant no public-literal allowance when absent.
OPTIONAL_SOURCE_PATHS = ('packages/desktop-app/api/src/routers/workspaces-router.ts', 'packages/desktop-app/api/src/services/provider/model-proxy-token.ts', 'packages/desktop-app/api/src/services/chat/managed-invitation-team.ts', 'packages/chrome-extension/codex-background.js', 'packages/chrome-extension/chunks/sentry-DA6_M-2w.js')

_ROLES = frozenset(('codex-extension-public-sentry-chunk-dsn', 'codex-extension-public-sentry-dsn', 'tool-git-author', 'reserved-websocket-fallback', 'telemetry-template-boundary', 'startup-log-template-boundary', 'schema-sender-email-pattern-example', 'schema-recipient-email-pattern-example', 'checkout-email-placeholder', 'public-support-question', 'public-support-billing', 'public-support-seat-upgrade', 'public-support-subscription-status', 'public-support-plan-change', 'public-tiktok-link', 'inline-message-content-id', 'synthetic-intro-message-id', 'public-github-ssh-host', 'default-local-user-sentinel', 'worker-api-key-identity-sentinel', 'gmail-send-as-endpoint', 'gmail-send-endpoint', 'local-provider-models-get-route', 'local-computer-metrics-get-route', 'legacy-release-api-path-check', 'runtime-manager-alias-template', 'managed-invitation-manager-alias-template', 'pipeline-controller-public-repository', 'pipeline-controller-public-source-repository', 'customer-vendor-existing-profile-guard', 'mobile-workspace-preview-uri', 'public-npm-publisher-main', 'public-npm-publisher-activation', 'npm-runtime-diagnostic-main-unavailable', 'npm-runtime-diagnostic-main-platform', 'npm-runtime-diagnostic-activation-unavailable', 'npm-runtime-diagnostic-activation-platform', 'npm-runtime-diagnostic-retry'))
_WINDOWS_SCHEMA_SUPPORT_ROLES = frozenset((
    'schema-sender-email-pattern-example', 'schema-recipient-email-pattern-example',
    'checkout-email-placeholder', 'public-support-question', 'public-support-billing',
    'public-support-seat-upgrade', 'public-support-subscription-status',
    'public-support-plan-change',
))
_WINDOWS_MEMBER_ROLES = {
    'resources/app.asar.unpacked/dist-electron/desktop-app/electron/customer-mac-guest-worker.js': _WINDOWS_SCHEMA_SUPPORT_ROLES,
    'resources/app.asar.unpacked/dist-electron/desktop-app/electron/customer-mac-model-admission.js': _WINDOWS_SCHEMA_SUPPORT_ROLES,
    'resources/app.asar.unpacked/dist-electron/desktop-app/electron/runtime-supervisor.js': _WINDOWS_SCHEMA_SUPPORT_ROLES,
    'resources/app.asar.unpacked/dist-electron/desktop-app/electron/runtime-generation-supervisor.js':
        _WINDOWS_SCHEMA_SUPPORT_ROLES | frozenset((
            'public-tiktok-link', 'tool-git-author', 'inline-message-content-id',
            'synthetic-intro-message-id', 'default-local-user-sentinel',
            'worker-api-key-identity-sentinel', 'public-github-ssh-host',
            'runtime-manager-alias-template', 'telemetry-template-boundary',
            'gmail-send-as-endpoint', 'gmail-send-endpoint',
        )),
}
_MAC_MEMBER_ROLES = {
    'Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/electron/customer-mac-guest-worker.js': _WINDOWS_SCHEMA_SUPPORT_ROLES,
    'Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/electron/customer-mac-model-admission.js': _WINDOWS_SCHEMA_SUPPORT_ROLES,
    'Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/electron/runtime-supervisor.js': _WINDOWS_SCHEMA_SUPPORT_ROLES,
    'Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/electron/runtime-generation-supervisor.js':
        _WINDOWS_SCHEMA_SUPPORT_ROLES | frozenset(('public-tiktok-link',)),
}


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
                or rule['sourcePath'] not in SOURCE_PATHS + OPTIONAL_SOURCE_PATHS
                or rule['category'] not in ('email-address', 'developer-profile', 'access-token')
                or rule['category'] == 'access-token' and not rule['role'].startswith('npm-runtime-diagnostic-')):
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


def _renderer_member(source_path, member, platform):
    if (source_path not in ('packages/types/schema/api.openapi.yaml',
                            'packages/types/schema/runtime-api.openapi.yaml',
                            'packages/types/src/i18n/translations/en.ts')
            or platform not in ('mac', 'win') or type(member) is not str):
        return False
    root = 'Contents/Resources/app.asar.unpacked/' if platform == 'mac' else 'resources/app.asar.unpacked/'
    return re.fullmatch(r'dist/assets/[A-Za-z0-9_-]{1,128}\.js', member.removeprefix(root)) is not None


def _types_member(source_path, member, platform):
    if platform not in ('mac', 'win') or type(member) is not str:
        return False
    root = 'Contents/Resources/app.asar.unpacked/' if platform == 'mac' else 'resources/app.asar.unpacked/'
    logical = member.removeprefix(root)
    if (platform in ('mac', 'win') and source_path == 'packages/types/schema/api.openapi.yaml'
            and member == root + 'node_modules/@aglit-ai/sdk/dist/schema/api.openapi.yaml'):
        return True
    members = {
        'packages/types/schema/api.openapi.yaml': (
            'dist/generated/tool-schemas.js', 'schema/api.openapi.yaml',
            'schema/api/components/schemas.yaml', 'schema/tool-schemas/task/p1_task.yaml'),
        'packages/types/schema/runtime-api.openapi.yaml': (
            'dist/generated/runtime-api-types.js', 'schema/runtime-api.openapi.yaml'),
        'packages/types/src/i18n/translations/en.ts': ('dist/i18n/translations/en.js',),
        'packages/types/src/social-links.ts': ('dist/social-links.js',),
    }.get(source_path, ())
    if platform in ('mac', 'win') and source_path == 'packages/types/schema/api.openapi.yaml':
        members += ('dist/generated/runtime-api-types.js',)
    # The API builder also copies these three authored schema leaves beside its
    # compiled types. Preserve the same exact source/context proof as npm copies.
    if (source_path in ('packages/types/schema/api.openapi.yaml',
                        'packages/types/schema/runtime-api.openapi.yaml')
            and logical in tuple('dist-electron/types/' + suffix for suffix in members
                                 if suffix.endswith('.yaml'))):
        return True
    return any(logical == prefix + suffix for prefix in (
        'node_modules/@aglit-ai/types/',
        'node_modules/@aglit-ai/shared-ui/node_modules/@aglit-ai/types/') for suffix in members)


def _renamed_npm_contexts(rule, body, start, match):
    # Only compiler bindings may change in these complete, source-bound checks.
    # Keep properties, strings, regex literals, operators and repeated bindings exact.
    if rule['role'] not in ('public-npm-publisher-main', 'public-npm-publisher-activation') and not rule['role'].startswith('npm-runtime-diagnostic-'):
        return
    context = rule['_context']
    if b"'" in context or b'`' in context:
        return
    events, bindings = [], {}
    tokens = re.finditer(rb'"(?:[^"\\]|\\.)*"|(?P<identifier>[A-Za-z_$][A-Za-z0-9_$]*)', context)
    for token in tokens:
        name = token.group('identifier')
        if name is None or context[max(0, token.start() - 1):token.start()] == b'.':
            continue
        if not context[token.end():].startswith((b'.', b'(', b'===', b',')):
            continue
        group = bindings.setdefault(name, 'binding' + str(len(bindings)))
        events.append((token.start(), token.end(), group))
    if not 1 <= len(bindings) <= 3 or len(events) > 16:
        return
    begin = rule['matchOffset']
    events.append((begin, begin + len(match), 'finding'))
    parts, at, seen = [rb'(?<![A-Za-z0-9_$])'], 0, set()
    for begin, end, group in sorted(events):
        if begin < at:
            return
        parts.append(re.escape(context[at:begin]))
        if group == 'finding':
            parts.append(b'(?P<finding>' + re.escape(match) + b')')
        elif group in seen:
            parts.append(('(?P=' + group + ')').encode())
        else:
            parts.append(('(?P<' + group + '>[A-Za-z_$][A-Za-z0-9_$]{0,63})').encode())
            seen.add(group)
        at = end
    parts.append(re.escape(context[at:]))
    window_start = max(0, start - 1024)
    for found in re.finditer(b''.join(parts), body[window_start:start + len(match) + 1024]):
        values = [found.group(group) for group in seen]
        if window_start + found.start('finding') == start and len(set(values)) == len(values):
            yield found.group(), found.start('finding') - found.start(), match, 'renamed-compiled-identifiers'


def _contexts(rule, member, platform, body, start):
    # Existing bundles retain the original reviewed compiled context. The fixed
    # types members additionally preserve authored YAML or TypeScript printer
    # property forms. No whitespace wildcard or email/domain-only proof is used.
    match = rule['_context'][rule['matchOffset']:rule['matchOffset'] + rule['matchBytes']]
    yield rule['_context'], rule['matchOffset'], match, 'reviewed-compiled-context'
    yield from _renamed_npm_contexts(rule, body, start, match)
    if not (_types_member(rule['sourcePath'], member, platform)
            or _renderer_member(rule['sourcePath'], member, platform)
            or rule['role'] == 'mobile-workspace-preview-uri'
            and _member_matches(rule['sourcePath'], member, platform, rule['role'])):
        return
    variants = [(rule['_snippet'], 'authored-expression')]
    text = rule['sourceSnippet']
    if rule['role'] == 'mobile-workspace-preview-uri':
        description = json.loads('{' + text + '}')['description']
        variants.append((('description:' + json.dumps(description, ensure_ascii=False)).encode(),
                         'windows-runtime-workspace-description'))
        if '`' not in description and '${' not in description:
            variants.append((('description:`' + description + '`').encode(),
                             'renderer-runtime-workspace-description'))
    property_value = re.fullmatch(r"([A-Za-z_][A-Za-z0-9_]*):\s*'([^'\r\n\\]*)'", text)
    if property_value:
        key, value = property_value.groups()
        variants += [((key + ": '" + value + "'").encode(), 'typescript-single-quoted-property'),
                     ((key + ': ' + json.dumps(value, ensure_ascii=False)).encode(), 'typescript-double-quoted-property')]
        variants += [((key + ':' + json.dumps(value, ensure_ascii=False)).encode(), 'renderer-double-quoted-property')]
        if '`' not in value and '${' not in value:
            variants.append(((key + ':`' + value + '`').encode(), 'renderer-template-property'))
    if rule['role'] in ('schema-sender-email-pattern-example', 'schema-recipient-email-pattern-example'):
        prefix = 'description: '
        if text.startswith(prefix):
            value = text[len(prefix):]
            encoded = json.dumps(value, ensure_ascii=False)
            variants += [((key + ': ' + encoded).encode(), 'typescript-schema-description')
                         for key in ('description', '"description"')]
            if '`' not in value and '${' not in value:
                variants.append((('description:`' + value + '`').encode(), 'renderer-schema-description'))
            if "'" not in value:
                variants.append((('description: ' + "'" + value + "'").encode(), 'typescript-schema-description-single'))
    for context, kind in variants:
        if context.count(match) != 1:
            continue
        offset = context.index(match)
        yield context, offset, match, kind
        # RFC email matching includes a leading apostrophe in a single-quoted
        # value. Admit it only inside this exact complete public property.
        if offset and context[offset - 1:offset] == b"'":
            yield context, offset - 1, b"'" + match, kind


_MAC_MCP_ROLES = frozenset((
    'schema-sender-email-pattern-example', 'schema-recipient-email-pattern-example',
    'checkout-email-placeholder', 'public-support-question', 'public-support-billing',
    'public-support-seat-upgrade', 'public-support-subscription-status',
    'public-support-plan-change', 'public-tiktok-link',
))


_MAC_SCHEMA_SUPPORT_ROLES = frozenset((
    'schema-sender-email-pattern-example', 'schema-recipient-email-pattern-example',
    'checkout-email-placeholder', 'public-support-question', 'public-support-billing',
    'public-support-seat-upgrade', 'public-support-subscription-status',
    'public-support-plan-change',
))
_MAC_MEMBER_ROLES = {
    'Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/electron/customer-mac-guest-worker.js': _MAC_SCHEMA_SUPPORT_ROLES,
    'Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/electron/runtime-supervisor.js': _MAC_SCHEMA_SUPPORT_ROLES,
    'Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/electron/customer-mac-model-admission.js': _MAC_SCHEMA_SUPPORT_ROLES,
    # This supervisor's bundled API carries these measured authored expressions.
    # Each still requires its fixed source snippet and complete compiled context.
    'Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/electron/runtime-generation-supervisor.js':
        _MAC_MCP_ROLES | frozenset((
            'tool-git-author', 'inline-message-content-id', 'synthetic-intro-message-id',
            'default-local-user-sentinel', 'worker-api-key-identity-sentinel',
            'public-github-ssh-host', 'runtime-manager-alias-template',
            'managed-invitation-manager-alias-template',
            'telemetry-template-boundary', 'gmail-send-as-endpoint', 'gmail-send-endpoint',
        )),
}


def _member_matches(source_path, member, platform, role=None):
    if platform not in ('mac', 'win') or type(member) is not str:
        return False
    root = 'Contents/Resources/app.asar.unpacked/' if platform == 'mac' else 'resources/app.asar.unpacked/'
    if role in ('codex-extension-public-sentry-dsn', 'codex-extension-public-sentry-chunk-dsn'):
        leaf = ('codex-background.js' if role == 'codex-extension-public-sentry-dsn'
                else 'chunks/sentry-DA6_M-2w.js')
        return (source_path == 'packages/chrome-extension/' + leaf
                and member == ('Contents/Resources/' if platform == 'mac' else 'resources/') + 'chrome-extension/' + leaf)
    if role.startswith('npm-runtime-diagnostic-'):
        leaves = ('main.js', 'public-desktop-activation-worker.js') if role == 'npm-runtime-diagnostic-retry' else ('main.js',) if role.startswith('npm-runtime-diagnostic-main-') else ('public-desktop-activation-worker.js',)
        return (platform == 'mac' and source_path == 'scripts/deploy/npm-runtime-readiness.cjs'
                and member in tuple(root + 'dist-electron/desktop-app/electron/' + leaf for leaf in leaves))
    if role in ('public-npm-publisher-main', 'public-npm-publisher-activation'):
        leaf = 'main.js' if role == 'public-npm-publisher-main' else 'public-desktop-activation-worker.js'
        return (platform == 'mac' and source_path == 'scripts/deploy/npm-runtime-readiness.cjs'
                and member == root + 'dist-electron/desktop-app/electron/' + leaf)
    if role == 'mobile-workspace-preview-uri':
        return (source_path == 'packages/types/schema/runtime-api.openapi.yaml'
                and (_types_member(source_path, member, platform)
                     or _renderer_member(source_path, member, platform)
                     or member in tuple(_WINDOWS_MEMBER_ROLES if platform == 'win' else _MAC_MEMBER_ROLES) +
                     (root + 'dist-electron/desktop-app/electron/main.js',
                      root + 'dist-electron/desktop-app/standalone/mcp-stdio-server.bundle.js')))
    # The fixed vendor guest account is a product protocol path, not a build
    # machine profile. Only this exact guard in a Desktop main bundle qualifies;
    # source and compiled context still have to prove the original match span.
    if role == 'customer-vendor-existing-profile-guard':
        return (source_path == 'packages/host-app/electron/customer-mac-vendor-consumer.ts'
                and member == root + 'dist-electron/desktop-app/electron/main.js')
    if role == 'pipeline-controller-public-source-repository':
        return source_path == 'packages/pipeline-app/src/pipeline-controller-source.cjs' and member in (
            root + 'dist-electron/desktop-app/electron/main.js',
            root + 'dist-electron/desktop-app/electron/runtime-generation-supervisor.js',
        )
    if role == 'pipeline-controller-public-repository':
        return source_path == 'packages/pipeline-app/src/pipeline-controller-manifest.cjs' and member in tuple(
            root + 'dist-electron/desktop-app/electron/' + leaf for leaf in
            ('main.js', 'pipeline-controller-manifest.json', 'pipeline-controller-worker.js', 'device-pipeline-command.js',
             'runtime-generation-supervisor.js'))
    # Each measured platform/member gets only its own fixed role set. A module
    # name alone does not confer another platform or customer-module scope.
    if platform == 'win' and member in _WINDOWS_MEMBER_ROLES:
        return role in _WINDOWS_MEMBER_ROLES[member]
    if platform == 'mac' and member in _MAC_MEMBER_ROLES:
        return role in _MAC_MEMBER_ROLES[member]
    if (platform == 'mac' and member == root +
            'dist-electron/desktop-app/standalone/mcp-stdio-server.bundle.js'):
        return role in _MAC_MCP_ROLES
    if member in (root + 'dist-electron/desktop-app/electron/main.js',
                  root + 'dist-electron/desktop-app/standalone/mcp-stdio-server.bundle.js'):

        return True
    if _types_member(source_path, member, platform) or _renderer_member(source_path, member, platform):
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
                or type(blobs) is not dict or not set(SOURCE_PATHS) <= set(blobs) <= set(SOURCE_PATHS + OPTIONAL_SOURCE_PATHS)
                or any(type(body) is not bytes or not 0 < len(body) <= 2 * 1024**2
                       for body in blobs.values())):
            raise ValueError('Exact immutable release source blobs required')
        self._source = source
        self._hashes = {name: _sha(body) for name, body in blobs.items()}
        self._rules = tuple(rule for rule in _packet()
                            if rule['_snippet'] in blobs.get(rule['sourcePath'], b''))

    def applies(self, member, platform):
        return any(_member_matches(rule['sourcePath'], member, platform, rule['role'])
                   for rule in self._rules)


    def requires_original_non_email_scan(self, member, platform):
        return (platform in ('mac', 'win') and type(member) is str
                and member.endswith('/dist/generated/runtime-api-types.js')
                and _types_member('packages/types/schema/api.openapi.yaml', member, platform))

    def prove(self, member, body, start, end, category, platform):
        if (not self.applies(member, platform)
                or type(body) is not bytes or not 0 < len(body) <= 64 * 1024**2
                or type(start) is not int or type(end) is not int
                or not 0 <= start < end <= len(body)
                or category not in ('email-address', 'developer-profile', 'access-token')):
            return None
        digest = _sha(body[start:end])
        for rule in self._rules:
            if (not _member_matches(rule['sourcePath'], member, platform, rule['role'])
                    or rule['category'] != category):
                continue
            for context, offset, match, kind in _contexts(rule, member, platform, body, start):
                begin = body.find(match, start, end)
                if begin < 0:
                    continue
                at = begin - offset
                if at < 0 or body[at:at + len(context)] != context:
                    continue
                return {'role': rule['role'], 'sourceCommit': self._source,
                        'sourcePath': rule['sourcePath'],
                        'sourceBlobSha256': self._hashes[rule['sourcePath']],
                        'sourceExpressionSha256': rule['sourceSnippetSha256'],
                        'contextSha256': _sha(context), 'contextFormat': kind,
                        'matchSha256': digest, 'start': start, 'end': end,
                        'maskStart': begin, 'maskEnd': begin + len(match)}

        return None
