"""Exact authored UI examples in compiled renderer fields, never email lists.

The trusted inspector supplies fixed blobs from the release Git tree. A complete
reviewed compiled field/expression and its unchanged authored expression must
both exist. Only their public value's overlap with the original finding is
masked; adjacent code and every other privacy category remain inspected.
"""
import hashlib
import json
import re

SOURCE_PATHS = (
    'packages/runtime-ui/src/components/CompanyEmailLoginDialog.tsx',
    'packages/runtime-ui/src/components/settings/SettingsDialog.tsx',
    'packages/shared-ui/src/components/UnmanagedEmployeeSetup.tsx',
    'packages/runtime-ui/src/components/aglit/RemoteEmployeeSelector.model.ts',
    'packages/runtime-ui/src/components/settings/TeamAccessSettings.tsx',
)
OPTIONAL_SOURCE_PATHS = (
    'packages/host-setup-shared/src/ui/product-intro-copy.json',
    'packages/host-setup-shared/src/ui/ProductIntroduction.tsx',
    'packages/host-setup-shared/src/ui/subscription-copy.json',
    'packages/desktop-app/src/components/settings/SharedSubscriptionSettings.tsx',
    'packages/runtime-ui/src/components/settings/SharedSubscriptionSettings.tsx',
    'packages/runtime-ui/src/management/pipelines/remote-browser.mts',
    'packages/runtime-ui/src/management/teams/browser.ts',
    'packages/runtime-ui/src/components/chat/multi-chat/MiniChatSettingsPopover.tsx',
    'packages/runtime-ui/src/components/chat/dialog/SessionParticipantsTab.tsx',
)
_IDENTIFIER = rb'[A-Za-z_$][A-Za-z0-9_$]{0,63}'
_INTRO_KEYS = ('titleLead', 'titleEnd', 'description', 'platformTitle',
               'platformDescription', 'personalPlanNotice', 'enterpriseLabel', 'enterpriseEmail')
_INTRO_FREE_RELEASE_KEYS = ('description', 'platformTitle', 'platformDescription',
                           'personalPlanNotice', 'freeReleaseNotice', 'enterpriseLabel', 'enterpriseEmail')
_INTRO_SUPPORT_KEYS = ('description', 'platformTitle', 'platformDescription',
                       'personalPlanNotice', 'freeReleaseNotice', 'supportLabel', 'supportEmail')
_INTRO_MARKETING_SUPPORT_KEYS = ('marketingHeadline', 'marketingDescription', *_INTRO_SUPPORT_KEYS)
_INTRO_SUPPORT_CONTACT = b'"supportEmail": "support@aglit.ai"'
_INTRO_SUPPORT_LINK = b'<a href={`mailto:${productIntro.supportEmail}`}>{productIntro.supportEmail}</a>'
_INTRO_CONTACT = b'"enterpriseEmail": "support@aglit.ai"'
_INTRO_IMPORT = b"import productIntro from './product-intro-copy.json';"
_INTRO_LINK = b'<a href={`mailto:${productIntro.enterpriseEmail}`}>{productIntro.enterpriseEmail}</a>'
_SUBSCRIPTION_KEYS = ('title', 'description', 'aiCredits', 'accountTrial',
                      'requiredAccess', 'personalUse', 'proPlan', 'enterprise')
_SUBSCRIPTION_COPY_SHA256 = '53673ff51ce250c1c40c675eb8c0ae49c23cbef7ba651cc9a42beaa895b3a7cb'
_SUBSCRIPTION_REMOTE_LOGIN_COPY_SHA256 = 'b7fe70ba9bff42d6a0ba42b92d0de8149936a4c54e0b822e8fc7e2f7ed892e95'
_SUBSCRIPTION_IMPORT = b"import subscriptionCopy from '../../../../host-setup-shared/src/ui/subscription-copy.json';"
_HOISTED_SUBSCRIPTION_CONTACT = re.compile(
    rb'(?<![A-Za-z0-9_$])(?P<binding>' + _IDENTIFIER + rb')='
    rb'(?P<quote>[`\"\'])(?P<expression>Enterprise use requires a license\. Contact '
    rb'(?P<public>support@aglit\.ai) for enterprise plans\.)(?P=quote),'
    rb'(?:'
    rb'(?P<remote_description_binding>' + _IDENTIFIER + rb')='
    rb'(?P<description_quote>[`\"\'])Sign in to control your other computers\.(?P=description_quote),'
    rb'(?P<remote_requirement_binding>' + _IDENTIFIER + rb')='
    rb'(?P<requirement_quote>[`\"\'])Anywhere Access requires a subscription after your 30-day account trial\.(?P=requirement_quote),'
    rb')?'
    + _IDENTIFIER + rb'=\{(?P<fields>(?:' + _IDENTIFIER + rb':' + _IDENTIFIER +
    rb',){0,15}' + _IDENTIFIER + rb':' + _IDENTIFIER + rb')\}')
_HOISTED_INTRO_CONTACT = re.compile(
    rb'(?<![A-Za-z0-9_$])(?P<binding>' + _IDENTIFIER + rb')='
    rb'(?P<quote>[`\"\'])(?P<public>support@aglit\.ai)(?P=quote),'
    + _IDENTIFIER + rb'=\{(?P<fields>(?:' + _IDENTIFIER + rb':' + _IDENTIFIER +
    rb',){0,15}' + _IDENTIFIER + rb':' + _IDENTIFIER + rb')\}')
# Patterns are fixed reviewed compiler forms, never constructed from artifacts.
_RULES = (
    ('chat-participant-invite-example', OPTIONAL_SOURCE_PATHS[8],
     b'type="email" aria-label="Participant email" placeholder="allen@aglit.ai"',
     rb'(?<![A-Za-z0-9_$])type:(?P<quote>[`\"\'])email(?P=quote),"aria-label":'
     rb'(?P<label_quote>[`\"\'])Participant email(?P=label_quote),placeholder:'
     rb'(?P<placeholder_quote>[`\"\'])(?P<public1>name@company\.com)(?P=placeholder_quote)'),
    ('chat-participant-invite-obfuscated-example', OPTIONAL_SOURCE_PATHS[8],
     b'type="email" aria-label="Participant email" placeholder="allen@aglit.ai"',
     rb'(?<![A-Za-z0-9_$])type:(?P<lookup>' + _IDENTIFIER + rb')\([0-9]{1,6}\),"aria-label":'
     rb'(?P=lookup)\([0-9]{1,6}\),placeholder:`(?P<public1>name@company\.com)`,value:'),
    ('pipeline-repository-example', OPTIONAL_SOURCE_PATHS[5],
     b"repository.placeholder = 'git@github.com:organization/repository.git';",
     rb'(?<![A-Za-z0-9_$])' + _IDENTIFIER + rb'\.placeholder=(?P<quote>[`\"\'])(?P<public1>git@github\.com):organization/repository\.git(?P=quote)'),
    ('teams-management-invite-example', OPTIONAL_SOURCE_PATHS[6],
     b"email.placeholder = 'person@example.com';",
     rb'(?<![A-Za-z0-9_$])' + _IDENTIFIER + rb'\.placeholder=(?P<quote>[`\"\'])(?P<public1>person@example\.com)(?P=quote)'),
    ('company-login-fixed-example', SOURCE_PATHS[0],
     b"const emailPlaceholder = 'name@example.com';",
     rb'(?<![A-Za-z0-9_$])emailPlaceholder:(?P<quote>[`\"\'])(?P<public1>name@example\.com)(?P=quote)'),
    ('company-login-example-pair', SOURCE_PATHS[0],
     b"return isRemoteScopedLink ? 'allen@aglit.ai' : 'name@example.com';",
     rb'\?`(?P<public1>name@company\.com)`:`(?P<public2>name@example\.com)`'),
    ('chat-invite-example', OPTIONAL_SOURCE_PATHS[7], b'placeholder="allen@aglit.ai"',
     rb'(?<![A-Za-z0-9_$])placeholder:(?P<quote>[`\"\'])(?P<public1>name@company\.com)(?P=quote)'),
    ('team-access-invite-example', SOURCE_PATHS[4], b'placeholder="name@example.com"',
     rb'(?<![A-Za-z0-9_$])placeholder:(?P<quote>[`\"\'])(?P<public1>name@example\.com)(?P=quote)'),
    ('bug-reporter-example', SOURCE_PATHS[1], b"reporterEmail: user?.email || 'you@example.com',",
     rb'(?<![A-Za-z0-9_$])reporterEmail:' + _IDENTIFIER + rb'\?\.email\|\|(?P<quote>[`\"\'])(?P<public1>you@example\.com)(?P=quote)'),
    ('spoof-input-example', SOURCE_PATHS[1], b'placeholder="allen@aglit.ai"',
     rb'(?<![A-Za-z0-9_$])placeholder:(?P<quote>[`\"\'])(?P<public1>user@company\.com)(?P=quote)'),
    ('settings-legal-contact', SOURCE_PATHS[1],
     b'For other data, email <a className="underline" href="mailto:legal@aglit.ai">legal@aglit.ai</a>.',
     rb'For other data, email `,\(0,' + _IDENTIFIER + rb'\.jsx\)\(`a`,\{className:`underline`,'
     rb'href:`mailto:(?P<public1>legal@aglit\.ai)`,children:`(?P<public2>legal@aglit\.ai)`\}\),`\.`'),
    ('operator-domain-hint', SOURCE_PATHS[1], b'<code>@aglit.ai</code>',
     rb'(?<![A-Za-z0-9_$])children:(?P<quote>[`\"\'])(?P<public1>@aglit\.ai)(?P=quote)'),
    ('employee-invite-example-pair', SOURCE_PATHS[2],
     b'placeholder="person@example.com, teammate@example.com"',
     rb'(?<![A-Za-z0-9_$])placeholder:(?P<quote>[`\"\'])(?P<public1>person@example\.com), (?P<public2>teammate@example\.com)(?P=quote)'),
    ('employee-alias-template', SOURCE_PATHS[3],
     b'return emailAlias === `${normalizedPreferredLocalPart}@aglit.ai`;',
     rb'===`\$\{' + _IDENTIFIER + rb'\}(?P<public1>@aglit\.ai)`'),
)


# These two complete anchor fields are authored in the subscription component.
# Bind each compiler form to its exact source expression; a bare sales address
# or a matching href in another context remains an ordinary privacy finding.
_RULES += tuple(
    (role, consumer, snippet, pattern)
    for consumer in OPTIONAL_SOURCE_PATHS[3:5]
    for role, snippet, pattern in (
        ('subscription-sales-action',
         b'href="mailto:sales@aglit.ai" onClick={followEnterpriseLink}>Contact sales</a>',
         rb'(?<![A-Za-z0-9_$])href:(?P<quote>[`\"\'])(?:mailto:)(?P<public1>sales@aglit\.ai)(?P=quote),onClick:'
         + _IDENTIFIER + rb',children:(?P<label_quote>[`\"\'])Contact sales(?P=label_quote)\}'),
        ('subscription-sales-contact',
         b'href="mailto:sales@aglit.ai" onClick={followEnterpriseLink}>sales@aglit.ai</a>',
         rb'(?<![A-Za-z0-9_$])href:(?P<quote>[`\"\'])(?:mailto:)(?P<public1>sales@aglit\.ai)(?P=quote),onClick:'
         + _IDENTIFIER + rb',children:(?P<label_quote>[`\"\'])(?P<public2>sales@aglit\.ai)(?P=label_quote)\}'),
    )
)


def _sha(value):
    return hashlib.sha256(value).hexdigest()


def _renderer(member, platform):
    if platform not in ('mac', 'win') or type(member) is not str:
        return False
    root = 'Contents/Resources/app.asar.unpacked/' if platform == 'mac' else 'resources/app.asar.unpacked/'
    return re.fullmatch(r'dist/assets/[A-Za-z0-9_-]{1,128}\.js', member.removeprefix(root)) is not None


class Provenance:
    def __init__(self, source, blobs):
        if (type(source) is not str or not re.fullmatch('[a-f0-9]{40}', source)
                or type(blobs) is not dict
                or not set(SOURCE_PATHS) <= set(blobs) <= set(SOURCE_PATHS + OPTIONAL_SOURCE_PATHS)
                or len(set(blobs) & set(OPTIONAL_SOURCE_PATHS[:2])) not in (0, 2)
                or (OPTIONAL_SOURCE_PATHS[2] in blobs) != (sum(name in blobs for name in OPTIONAL_SOURCE_PATHS[3:5]) == 1)
                or sum(name in blobs for name in OPTIONAL_SOURCE_PATHS[3:5]) > 1
                or any(type(value) is not bytes or not 0 < len(value) <= 2 * 1024**2
                       for value in blobs.values())):
            raise ValueError('Exact bounded renderer source blobs required')
        self._source = source
        self._hashes = {name: _sha(value) for name, value in blobs.items()}
        self._rules = [(role, name, snippet, re.compile(pattern))
                       for role, name, snippet, pattern in _RULES if snippet in blobs.get(name, b'')]
        self._intro_contact = False
        self._intro_keys = None
        if all(name in blobs for name in OPTIONAL_SOURCE_PATHS[:2]):
            def unique(pairs):
                result = {}
                for key, value in pairs:
                    if key in result:
                        raise ValueError('Unique authored product-copy properties required')
                    result[key] = value
                return result
            copy = json.loads(blobs[OPTIONAL_SOURCE_PATHS[0]], object_pairs_hook=unique)
            support = type(copy) is dict and tuple(copy) in (_INTRO_SUPPORT_KEYS, _INTRO_MARKETING_SUPPORT_KEYS)
            field = 'supportEmail' if support else 'enterpriseEmail'
            contact = _INTRO_SUPPORT_CONTACT if support else _INTRO_CONTACT
            link = _INTRO_SUPPORT_LINK if support else _INTRO_LINK
            self._intro_contact = (type(copy) is dict and (support or tuple(copy) in (_INTRO_KEYS, _INTRO_FREE_RELEASE_KEYS))
                and copy.get(field) == 'support@aglit.ai'
                and blobs[OPTIONAL_SOURCE_PATHS[0]].count(contact) == 1
                and _INTRO_IMPORT in blobs[OPTIONAL_SOURCE_PATHS[1]]
                and link in blobs[OPTIONAL_SOURCE_PATHS[1]])
            if self._intro_contact:
                self._intro_keys = tuple(copy)
                self._intro_field = field.encode('ascii')
                self._intro_expression = contact
                self._rules.append(('product-intro-public-contact', OPTIONAL_SOURCE_PATHS[0],
                    contact, re.compile(rb'(?<![A-Za-z0-9_$])' + self._intro_field + rb':'
                    rb'(?P<quote>[`\"\'])(?P<public1>support@aglit\.ai)(?P=quote)')))
        self._subscription_consumer = next((name for name in OPTIONAL_SOURCE_PATHS[3:5] if name in blobs), None)
        self._subscription_keys = ({
            _SUBSCRIPTION_COPY_SHA256: _SUBSCRIPTION_KEYS,
            _SUBSCRIPTION_REMOTE_LOGIN_COPY_SHA256:
                _SUBSCRIPTION_KEYS + ('remoteLoginDescription', 'remoteLoginRequirement'),
        }.get(_sha(blobs[OPTIONAL_SOURCE_PATHS[2]]))
            if self._subscription_consumer else None)
        self._subscription_contact = (self._subscription_keys is not None
            and _SUBSCRIPTION_IMPORT in blobs[self._subscription_consumer]
            and b'{subscriptionCopy.title}' in blobs[self._subscription_consumer]
            and b'{subscriptionCopy.description}' in blobs[self._subscription_consumer])

    def applies(self, member, platform):
        return (bool(self._rules) or self._subscription_contact) and _renderer(member, platform)

    def prove(self, member, body, start, end, category, platform):
        if (not self.applies(member, platform) or category != 'email-address'
                or type(body) is not bytes or not 0 < len(body) <= 64 * 1024**2
                or type(start) is not int or type(end) is not int
                or not 0 <= start < end <= len(body)):
            return None
        for role, name, snippet, pattern in self._rules:
            for match in pattern.finditer(body, max(0, start - 256), min(len(body), end + 256)):
                for group in pattern.groupindex:
                    if not group.startswith('public'):
                        continue
                    begin, finish = match.span(group)
                    if not start <= begin < finish <= end:
                        continue
                    return {'role': role, 'sourceCommit': self._source, 'sourcePath': name,
                            'sourceBlobSha256': self._hashes[name],
                            'sourceExpressionSha256': _sha(snippet),
                            'contextSha256': _sha(match.group()),
                            'matchSha256': _sha(body[start:end]),
                            'start': start, 'end': end, 'maskStart': begin, 'maskEnd': finish}
        if self._intro_contact:
            # Rolldown may hoist JSON strings immediately before its complete
            # generated object. Bind the literal to every authored property in
            # order, and to this object's single enterpriseEmail reference.
            # No bare email, identifier, file, or later assignment is exempted.
            for match in _HOISTED_INTRO_CONTACT.finditer(body, max(0, start - 256),
                                                        min(len(body), end + 2048)):
                fields = [tuple(item.split(b':')) for item in match['fields'].split(b',')]
                if tuple(key.decode('ascii') for key, _ in fields) != self._intro_keys:
                    continue
                binding = match['binding']
                if fields[-1] != (self._intro_field, binding) or sum(value == binding for _, value in fields) != 1:
                    continue
                begin, finish = match.span('public')
                if not start <= begin < finish <= end:
                    continue
                name = OPTIONAL_SOURCE_PATHS[0]
                return {'role': 'product-intro-hoisted-public-contact', 'sourceCommit': self._source,
                        'sourcePath': name, 'sourceBlobSha256': self._hashes[name],
                        'sourceExpressionSha256': _sha(self._intro_expression),
                        'contextSha256': _sha(match.group()), 'matchSha256': _sha(body[start:end]),
                        'start': start, 'end': end, 'maskStart': begin, 'maskEnd': finish}
        if self._subscription_contact:
            # Bind this one authored JSON value to the complete hoisted object,
            # not to an email or an arbitrary occurrence in a renderer chunk.
            for match in _HOISTED_SUBSCRIPTION_CONTACT.finditer(body, max(0, start - 256),
                                                               min(len(body), end + 2048)):
                fields = [tuple(item.split(b':')) for item in match['fields'].split(b',')]
                if tuple(key.decode('ascii') for key, _ in fields) != self._subscription_keys:
                    continue
                binding = match['binding']
                enterprise_index = self._subscription_keys.index('enterprise')
                if fields[enterprise_index] != (b'enterprise', binding) or sum(value == binding for _, value in fields) != 1:
                    continue
                remote_bindings = (match['remote_description_binding'], match['remote_requirement_binding'])
                if self._subscription_keys == _SUBSCRIPTION_KEYS:
                    if any(value is not None for value in remote_bindings):
                        continue
                elif (fields[-2:] != [(b'remoteLoginDescription', remote_bindings[0]),
                                     (b'remoteLoginRequirement', remote_bindings[1])]
                      or any(binding is None or sum(value == binding for _, value in fields) != 1
                             for binding in remote_bindings)):
                    continue
                begin, finish = match.span('public')
                if not start <= begin < finish <= end:
                    continue
                name = OPTIONAL_SOURCE_PATHS[2]
                return {'role': 'subscription-hoisted-public-contact', 'sourceCommit': self._source,
                        'sourcePath': name, 'sourceBlobSha256': self._hashes[name],
                        'consumerPath': self._subscription_consumer,
                        'consumerBlobSha256': self._hashes[self._subscription_consumer],
                        'sourceExpressionSha256': _sha(match['expression']),
                        'contextSha256': _sha(match.group()), 'matchSha256': _sha(body[start:end]),
                        'start': start, 'end': end, 'maskStart': begin, 'maskEnd': finish}
        return None
