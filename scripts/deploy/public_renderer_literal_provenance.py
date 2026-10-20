"""Exact authored UI examples in compiled renderer fields, never email lists.

The trusted inspector supplies fixed blobs from the release Git tree. A complete
reviewed compiled field/expression and its unchanged authored expression must
both exist. Only their public value's overlap with the original finding is
masked; adjacent code and every other privacy category remain inspected.
"""
import hashlib
import re

SOURCE_PATHS = (
    'packages/desktop-app/src/components/CompanyEmailLoginDialog.tsx',
    'packages/desktop-app/src/components/chat/multi-chat/MiniChatSettingsPopover.tsx',
    'packages/desktop-app/src/components/settings/SettingsDialog.tsx',
    'packages/shared-ui/src/components/UnmanagedEmployeeSetup.tsx',
    'packages/desktop-app/src/components/aglit/RemoteEmployeeSelector.model.ts',
    'packages/desktop-app/src/components/settings/TeamAccessSettings.tsx',
)
_IDENTIFIER = rb'[A-Za-z_$][A-Za-z0-9_$]{0,63}'
# Patterns are fixed reviewed compiler forms, never constructed from artifacts.
_RULES = (
    ('company-login-example-pair', SOURCE_PATHS[0],
     b"return isRemoteScopedLink ? 'allen@aglit.ai' : 'name@example.com';",
     rb'\?`(?P<public1>name@company\.com)`:`(?P<public2>name@example\.com)`'),
    ('chat-invite-example', SOURCE_PATHS[1], b'placeholder="allen@aglit.ai"',
     rb'(?<![A-Za-z0-9_$])placeholder:(?P<quote>[`\"\'])(?P<public1>name@company\.com)(?P=quote)'),
    ('team-access-invite-example', SOURCE_PATHS[5], b'placeholder="name@example.com"',
     rb'(?<![A-Za-z0-9_$])placeholder:(?P<quote>[`\"\'])(?P<public1>name@example\.com)(?P=quote)'),
    ('bug-reporter-example', SOURCE_PATHS[2], b"reporterEmail: user?.email || 'you@example.com',",
     rb'(?<![A-Za-z0-9_$])reporterEmail:' + _IDENTIFIER + rb'\?\.email\|\|(?P<quote>[`\"\'])(?P<public1>you@example\.com)(?P=quote)'),
    ('spoof-input-example', SOURCE_PATHS[2], b'placeholder="allen@aglit.ai"',
     rb'(?<![A-Za-z0-9_$])placeholder:(?P<quote>[`\"\'])(?P<public1>user@company\.com)(?P=quote)'),
    ('operator-domain-hint', SOURCE_PATHS[2], b'<code>@aglit.ai</code>',
     rb'(?<![A-Za-z0-9_$])children:(?P<quote>[`\"\'])(?P<public1>@aglit\.ai)(?P=quote)'),
    ('employee-invite-example-pair', SOURCE_PATHS[3],
     b'placeholder="person@example.com, teammate@example.com"',
     rb'(?<![A-Za-z0-9_$])placeholder:(?P<quote>[`\"\'])(?P<public1>person@example\.com), (?P<public2>teammate@example\.com)(?P=quote)'),
    ('employee-alias-template', SOURCE_PATHS[4],
     b'return emailAlias === `${normalizedPreferredLocalPart}@aglit.ai`;',
     rb'===`\$\{' + _IDENTIFIER + rb'\}(?P<public1>@aglit\.ai)`'),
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
                or type(blobs) is not dict or set(blobs) != set(SOURCE_PATHS)
                or any(type(value) is not bytes or not 0 < len(value) <= 2 * 1024**2
                       for value in blobs.values())):
            raise ValueError('Exact bounded renderer source blobs required')
        self._source = source
        self._hashes = {name: _sha(value) for name, value in blobs.items()}
        self._rules = [(role, name, snippet, re.compile(pattern))
                       for role, name, snippet, pattern in _RULES if snippet in blobs[name]]

    def applies(self, member, platform):
        return bool(self._rules) and _renderer(member, platform)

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
        return None
