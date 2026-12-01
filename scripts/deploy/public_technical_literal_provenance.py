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

_PACKET_SHA256 = '29b60e64d1f4b3c1fff1494e1e3afaf595d66560439786a1133c03142707cd99'
SOURCE_PATHS = ('packages/pipeline-app/src/device-pipeline-controls.cjs', 'packages/desktop-app/api/src/middleware/remote-api-access-security-middleware.ts', 'packages/desktop-app/api/src/remote-access-server.ts', 'packages/desktop-app/api/src/services/chat/invitation-email-sender.ts', 'packages/desktop-app/api/src/services/core/auto-updater-service.ts', 'packages/desktop-app/api/src/services/core/telemetry-proxy-service.ts', 'packages/desktop-app/api/src/services/task/task-email-relay-service.ts', 'packages/desktop-app/api/src/services/tool/shared/tool-git.ts', 'packages/desktop-app/electron/main.ts', 'packages/public-api/src/worker/team-access-catalog-shared.ts', 'packages/types/schema/api.openapi.yaml', 'packages/types/schema/runtime-api.openapi.yaml', 'packages/types/src/i18n/translations/en.ts', 'packages/types/src/social-links.ts', 'packages/pipeline-app/src/pipeline-controller-manifest.cjs', 'packages/pipeline-app/src/pipeline-controller-source.cjs', 'packages/host-app/electron/customer-mac-vendor-consumer.ts', 'scripts/deploy/npm-runtime-readiness.cjs', 'scripts/deploy/npm-runtime-contract.cjs')
# Removed source paths grant no public-literal allowance when absent.
OPTIONAL_SOURCE_PATHS = ('packages/root-workspace/src/tools/custom_web_microsoft_365/actions/generated/impl.ts', 'packages/root-workspace/src/tools/custom_web_gmail/actions/generated/impl.ts', 'packages/root-workspace/skills/aglit-connect-devices/references/connection-guide.md', 'packages/root-workspace/skills/agentic-dev-swarm/SKILL.md', 'packages/desktop-app/api/src/routers/workspaces-router.ts', 'packages/desktop-app/api/src/services/provider/model-proxy-token.ts', 'packages/desktop-app/api/src/services/chat/managed-invitation-team.ts', 'packages/chrome-extension/codex-background.js', 'packages/chrome-extension/chunks/sentry-DA6_M-2w.js')

_ROLES = frozenset(('npm-runtime-diagnostic-controller-barrier', 'enterprise-sales-link-label', 'enterprise-sales-mailto-target', 'generated-microsoft-drive-conflict-behavior', 'generated-gmail-send-as-endpoint', 'generated-gmail-send-endpoint', 'connection-guide-account-example', 'codex-extension-public-sentry-chunk-dsn', 'codex-extension-public-sentry-dsn', 'tool-git-author', 'reserved-websocket-fallback', 'telemetry-template-boundary', 'startup-log-template-boundary', 'schema-sender-email-pattern-example', 'schema-recipient-email-pattern-example', 'checkout-email-placeholder', 'public-support-question', 'public-support-billing', 'public-support-seat-upgrade', 'public-support-subscription-status', 'public-support-plan-change', 'public-tiktok-link', 'inline-message-content-id', 'synthetic-intro-message-id', 'public-github-ssh-host', 'default-local-user-sentinel', 'worker-api-key-identity-sentinel', 'gmail-send-as-endpoint', 'gmail-send-endpoint', 'local-provider-models-get-route', 'local-computer-metrics-get-route', 'legacy-release-api-path-check', 'runtime-manager-alias-template', 'managed-invitation-manager-alias-template', 'pipeline-controller-public-repository', 'pipeline-controller-public-source-repository', 'customer-vendor-existing-profile-guard', 'mobile-workspace-preview-uri', 'public-npm-publisher-main', 'public-npm-publisher-activation', 'npm-runtime-diagnostic-main-unavailable', 'npm-runtime-diagnostic-main-platform', 'npm-runtime-diagnostic-activation-unavailable', 'npm-runtime-diagnostic-activation-platform', 'npm-runtime-diagnostic-retry', 'npm-runtime-diagnostic-main-distribution', 'npm-runtime-diagnostic-activation-distribution', 'npm-runtime-diagnostic-main-inspection-environment', 'npm-runtime-diagnostic-activation-inspection-environment', 'npm-runtime-diagnostic-main-environment', 'npm-runtime-diagnostic-activation-environment', 'npm-runtime-diagnostic-parts-unavailable', 'npm-runtime-diagnostic-archives-unavailable'))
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
            'runtime-manager-alias-template', 'managed-invitation-manager-alias-template',
            'telemetry-template-boundary',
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
    if not 0 < len(raw) <= 65536 or _sha(raw) != _PACKET_SHA256:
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
    if not 1 <= len(bindings) <= 4 or len(events) > 16:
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
    if role == 'generated-microsoft-drive-conflict-behavior':
        return (source_path == 'packages/root-workspace/src/tools/custom_web_microsoft_365/actions/generated/impl.ts'
                and member == 'node_modules/@aglit-ai/root-workspace/dist/tools/custom_web_microsoft_365/actions/generated/impl.js')
    if role in ('generated-gmail-send-as-endpoint', 'generated-gmail-send-endpoint'):
        return (source_path == 'packages/root-workspace/src/tools/custom_web_gmail/actions/generated/impl.ts'
                and member == 'node_modules/@aglit-ai/root-workspace/dist/tools/custom_web_gmail/actions/generated/impl.js')
    if role in ('enterprise-sales-link-label', 'enterprise-sales-mailto-target'):
        return (source_path == 'packages/root-workspace/skills/agentic-dev-swarm/SKILL.md'
                and member in (root + 'dist-electron/desktop-app/electron/main.js',
                               root + 'dist-electron/desktop-app/electron/skills/agentic-dev-swarm/SKILL.md'))
    if role == 'connection-guide-account-example':
        return (source_path == 'packages/root-workspace/skills/aglit-connect-devices/references/connection-guide.md'
                and member in tuple(root + 'dist-electron/desktop-app/' + leaf for leaf in (
                    'electron/main.js', 'electron/runtime-generation-supervisor.js',
                    'standalone/mcp-stdio-server.bundle.js',
                    'electron/skills/aglit-connect-devices/references/connection-guide.md')))
    if role in ('codex-extension-public-sentry-dsn', 'codex-extension-public-sentry-chunk-dsn'):
        leaf = ('codex-background.js' if role == 'codex-extension-public-sentry-dsn'
                else 'chunks/sentry-DA6_M-2w.js')
        return (source_path == 'packages/chrome-extension/' + leaf
                and member == ('Contents/Resources/' if platform == 'mac' else 'resources/') + 'chrome-extension/' + leaf)
    if role == 'npm-runtime-diagnostic-controller-barrier':
        # The controller worker's staging runtime barrier names the same public npm diagnostics.
        return source_path == 'packages/pipeline-app/src/device-pipeline-controls.cjs' and member == root + 'dist-electron/desktop-app/electron/pipeline-controller-worker.js'
    if role.startswith('npm-runtime-diagnostic-'):
        shared = ('npm-runtime-diagnostic-retry', 'npm-runtime-diagnostic-parts-unavailable',
                  'npm-runtime-diagnostic-archives-unavailable')
        if role in shared:
            leaves = ('main.js', 'public-desktop-activation-worker.js')
        elif role.startswith('npm-runtime-diagnostic-main-'):
            leaves = ('main.js',)
        else:
            leaves = ('public-desktop-activation-worker.js',)
        return (platform in ('mac', 'win') and source_path == ('scripts/deploy/npm-runtime-contract.cjs' if role.endswith('-inspection-environment') else 'scripts/deploy/npm-runtime-readiness.cjs')
                and member in tuple(root + 'dist-electron/desktop-app/electron/' + leaf for leaf in leaves))
    if role in ('public-npm-publisher-main', 'public-npm-publisher-activation'):
        leaf = 'main.js' if role == 'public-npm-publisher-main' else 'public-desktop-activation-worker.js'
        return (platform in ('mac', 'win') and source_path == 'scripts/deploy/npm-runtime-readiness.cjs'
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
            ('main.js', 'pipeline-controller-manifest.json', 'pipeline-controller-worker.js', 'pipeline-controller-host.js',
             'device-pipeline-command.js', 'runtime-generation-supervisor.js'))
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

    def vrm_ranges(self, member, body):
        return _vrm_png_ranges(self._source, member, body) or _png_source_ranges(self._source, member, body)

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


def _vrm_png_ranges(source, member, body):
    # Two measured email-shaped sequences are compressed texture bytes, not
    # text. Admit only those exact spans in the original source-owned avatar.
    # Every remaining byte, including JSON/PNG metadata, retains full scanning.
    if (member != 'dist/models/aglit-original.vrm' or len(body) != 19537044
            or _sha(body) != '49854ba9760a4a80e51d2a6683520b256411b56d2261bccab455b68b9968ddfc'):
        return ()
    import os
    import struct
    import subprocess
    import zlib
    asset = 'packages/desktop-app/public/models/aglit-original.vrm'
    found = subprocess.run(['git', '--no-replace-objects', 'ls-tree', '-z', source, '--', asset],
                           cwd=pathlib.Path(__file__).resolve().parents[2], stdin=subprocess.DEVNULL,
                           stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=20,
                           env={**os.environ, 'GIT_NO_LAZY_FETCH': '1', 'GIT_OPTIONAL_LOCKS': '0'})
    oid = '09a18331c3f538be598b4075711aa8f77c0e0294'
    expected = ('100644 blob ' + oid + '\t' + asset + '\0').encode()
    if (found.returncode != 0 or found.stdout != expected
            or hashlib.sha1(b'blob ' + str(len(body)).encode() + b'\0' + body).hexdigest() != oid):
        raise ValueError('Original avatar source required')
    if struct.unpack('<4sII', body[:12]) != (b'glTF', 2, len(body)):
        raise ValueError('Original GLB framing required')
    json_size, json_kind = struct.unpack('<II', body[12:20])
    if json_kind != 0x4e4f534a or not 0 < json_size <= 2 * 1024**2:
        raise ValueError('Original GLB JSON required')
    document = json.loads(body[20:20 + json_size])
    binary = 28 + json_size
    bin_size, bin_kind = struct.unpack('<II', body[20 + json_size:binary])
    if bin_kind != 0x004e4942 or binary + bin_size != len(body):
        raise ValueError('Original GLB binary framing required')
    spans = (
        (5621793, 5621801, 7, '21e363597eebd442ec6dd09036d2b447d1fda3ac9516420334b752dbc595a31d',
         '50bb8ca775d1e139576574eee47bb78cda5d64303856f1ec71853e569693dfc2',
         '065757c3598e66cf36f382631ddfb99d301a05f18c69dcba7ba0dae08d25e0f2'),
        (8459421, 8459432, 8, 'ddb131b43cb6264958728b7457acb70d9101a4dd5351222b1ff90c64d15bd1a9',
         '4b4754cb58579f75a5cb3a82f1fb59796322658c1b0f2a0d73f5748c1f4d83d8',
         '8911f18209a43f7bbcee244f4430193eafa1bf1d752cb68ed356bf3d8b5f0636'),
    )
    for start, end, index, png_sha, span_sha, context_sha in spans:
        image = document['images'][index]
        view = document['bufferViews'][image['bufferView']]
        at = binary + view.get('byteOffset', 0)
        png = body[at:at + view['byteLength']]
        if (image.get('mimeType') != 'image/png' or view.get('buffer', 0) != 0
                or _sha(png) != png_sha or png[:8] != b'\x89PNG\r\n\x1a\n'
                or _sha(body[start:end]) != span_sha or _sha(body[start - 32:end + 32]) != context_sha):
            raise ValueError('Original PNG occurrence required')
        position, data, inside, ended = 8, [], False, False
        while position < len(png):
            size = struct.unpack('>I', png[position:position + 4])[0]
            kind = png[position + 4:position + 8]
            chunk = png[position + 8:position + 8 + size]
            if position + size + 12 > len(png):
                raise ValueError('Closed PNG framing required')
            crc = struct.unpack('>I', png[position + 8 + size:position + 12 + size])[0]
            if zlib.crc32(kind + chunk) & 0xffffffff != crc:
                raise ValueError('Original PNG checksum required')
            if position == 8 and (kind != b'IHDR' or struct.unpack('>IIBBBBB', chunk) != (4096, 4096, 8, 6, 0, 0, 0)):
                raise ValueError('Original texture dimensions required')
            if kind == b'IDAT':
                data.append(chunk)
                inside |= at + position + 8 <= start < end <= at + position + 8 + size
            if kind == b'IEND':
                if size != 0 or position + 12 != len(png):
                    raise ValueError('Closed PNG required')
                ended = True
            position += size + 12
        decoder = zlib.decompressobj()
        expected_size = 4096 * (4096 * 4 + 1)
        decoded = decoder.decompress(b''.join(data), expected_size + 1)
        if (not inside or not ended or not decoder.eof or decoder.unused_data or decoder.unconsumed_tail
                or len(decoded) != expected_size or any(value > 4 for value in decoded[::4096 * 4 + 1])):
            raise ValueError('Original decoded texture framing required')
    return tuple((start, end) for start, end, *_ in spans)


def _png_source_ranges(source, member, body):
    # One further measured compressed IDAT occurrence in the original image.
    # This is an exact source/context span proof, never a PNG/hash exemption.
    if (member != 'dist/models/lucas-transparent-v2.png' or len(body) != 244699
            or _sha(body) != '498234dee3c8aa80bf3331d3c0a8fbad0d569b72ca0d6e9baf39e1f01bf2a99c'):
        return ()
    import os
    import struct
    import subprocess
    import zlib
    asset, oid = 'packages/desktop-app/public/models/lucas-transparent-v2.png', '75b6e9d4b5336f95b1f942fb413e98445195c6ad'
    found = subprocess.run(['git', '--no-replace-objects', 'ls-tree', '-z', source, '--', asset],
                           cwd=pathlib.Path(__file__).resolve().parents[2], stdin=subprocess.DEVNULL,
                           stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=20,
                           env={**os.environ, 'GIT_NO_LAZY_FETCH': '1', 'GIT_OPTIONAL_LOCKS': '0'})
    if (found.returncode != 0 or found.stdout != ('100644 blob ' + oid + '\t' + asset + '\0').encode()
            or hashlib.sha1(b'blob ' + str(len(body)).encode() + b'\0' + body).hexdigest() != oid
            or body[:8] != b'\x89PNG\r\n\x1a\n'):
        raise ValueError('Original image source required')
    start, end = 50377, 50383
    if (_sha(body[start:end]) != 'c635bfede595339f63922f72cea81181af070070af7b7cba85dca70a29842a89'
            or _sha(body[start-32:end+32]) != '81a3d748cfaa05eb982a1b10ae5b8f66bee2aded8fecc29ece047d72802cfe87'):
        raise ValueError('Original compressed image context required')
    position, parts, inside, ended = 8, [], False, False
    while position < len(body):
        size = struct.unpack('>I', body[position:position+4])[0]
        kind, chunk = body[position+4:position+8], body[position+8:position+8+size]
        if position + size + 12 > len(body):
            raise ValueError('Closed image framing required')
        crc = struct.unpack('>I', body[position+8+size:position+12+size])[0]
        if zlib.crc32(kind+chunk) & 0xffffffff != crc:
            raise ValueError('Original image CRC required')
        if position == 8 and (kind != b'IHDR' or struct.unpack('>IIBBBBB',chunk) != (480,480,8,6,0,0,0)):
            raise ValueError('Original image dimensions required')
        if kind == b'IDAT':
            parts.append(chunk)
            inside |= position+8 <= start < end <= position+8+size
        if kind == b'IEND':
            if size != 0 or position+12 != len(body):
                raise ValueError('Closed image required')
            ended = True
        position += size+12
    decoder = zlib.decompressobj()
    expected_size = 480 * (480*4+1)
    decoded = decoder.decompress(b''.join(parts),expected_size+1)
    if (not inside or not ended or not decoder.eof or decoder.unused_data or decoder.unconsumed_tail
            or len(decoded) != expected_size or any(value>4 for value in decoded[::480*4+1])):
        raise ValueError('Original decoded image required')
    return ((start,end),)
