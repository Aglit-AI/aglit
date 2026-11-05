"""Classify only a complete static API-route literal from exact release schemas.

The trusted parent supplies the two fixed, immutable release-source blobs. No
source command, URL, caller catalog or filesystem lookup is accepted here. Only
the original developer-profile finding span can be masked; no route prefix,
member, directory, email, encoded view or arbitrary file URI is exempted.
The fixed main/API/MCP bundles and named client/generated-metadata modules only
select this proof; every other byte remains subject to scanning.
"""
import hashlib
import json
import re

SOURCE_PATHS = ('packages/types/schema/api.openapi.yaml',
                'packages/types/schema/public-api.openapi.yaml')
_MEMBERS = {'mac': 'Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/electron/main.js',
            'win': 'resources/app.asar.unpacked/dist-electron/desktop-app/electron/main.js'}
_API_ROOTS = {'mac': 'Contents/Resources/app.asar.unpacked/',
              'win': 'resources/app.asar.unpacked/'}
_API_MODULE = re.compile(r'dist-electron/desktop-app/api/src/(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_-]+\.js')
_PATH = re.compile(rb'  (/[A-Za-z0-9_./{}:-]{1,1024}):[ \t]*$')
_INLINE_PATH = re.compile(rb'  (/[A-Za-z0-9_./{}:-]{1,1024}):[ \t]*(\{.*\})[ \t]*$')
_METHOD = re.compile(rb'    (get|head|post|put|patch|delete|options|trace):[ \t]*$')
_USER_API_ROOT = re.compile(rb'^/(?:api/)?users/')
_PARAM = re.compile(rb'\{([A-Za-z_][A-Za-z0-9_]*)\}')


def _routes(blob):
    if type(blob) is not bytes or not 0 < len(blob) <= 2 * 1024**2:
        raise ValueError('Bounded exact API source required')
    blob.decode('utf-8')
    if b'\0' in blob:
        raise ValueError('Text API source required')
    active = seen = False
    declared = set()
    route = None
    result = set()
    for line in blob.splitlines():
        if line == b'paths:':
            if seen:
                raise ValueError('One API paths mapping required')
            active = seen = True
            continue
        if not active:
            continue
        if line and line[:1] not in b' \t#':
            active = False
            continue
        inline = _INLINE_PATH.fullmatch(line)
        path = _PATH.fullmatch(line) or inline
        inline_methods = {}
        if inline:
            inline_methods = json.loads(inline[2])
            if type(inline_methods) is not dict:
                raise ValueError('Authored API path mapping required')
        if path:
            route = path[1]
            if route in declared or route.startswith(b'//'):
                raise ValueError('Unique authored API paths required')
            declared.add(route)
            if not _USER_API_ROOT.match(route):
                route = None
                continue
            # Query/fragment/URI authority and escape syntax never enter a path.
            forms = {route, _PARAM.sub(rb':\1', route)}
            forms |= {p[4:] for p in tuple(forms) if p.startswith(b'/api/')}
            forms |= {b'/api' + p for p in tuple(forms) if not p.startswith(b'/api/')}
            result.update(forms)
            for method in inline_methods:
                if method in ('get', 'head', 'post', 'put', 'patch', 'delete', 'options', 'trace'):
                    result.add(method.upper().encode('ascii') + b' ' + route)
            continue
        if line.startswith(b'  ') and not line.startswith(b'   ') and line.strip() and not line.lstrip().startswith(b'#'):
            route = None
        method = _METHOD.fullmatch(line)
        if route is not None and method:
            # Generated route descriptions use the authored OpenAPI spelling.
            result.add(method[1].upper() + b' ' + route)
    if not seen or not declared or len(result) > 10000:
        raise ValueError('Bounded authored API routes required')
    return result


class Provenance:
    def __init__(self, source, blobs):
        if (type(source) is not str or not re.fullmatch('[a-f0-9]{40}', source)
                or type(blobs) is not dict or set(blobs) != set(SOURCE_PATHS)):
            raise ValueError('Exact release API source required')
        self._routes = frozenset().union(*(_routes(blobs[name]) for name in SOURCE_PATHS))
        if not self._routes:
            raise ValueError('Declared public user API routes required')
        self._source = source
        self._catalog = hashlib.sha256(b''.join(hashlib.sha256(blobs[name]).digest()
                                               for name in SOURCE_PATHS)).hexdigest()

    def applies(self, member, platform):
        if platform not in _MEMBERS or type(member) is not str or len(member) > 2048:
            return False
        if (member == _MEMBERS[platform] or member == _API_ROOTS[platform] +
                'dist-electron/desktop-app/electron/runtime-generation-supervisor.js'):
            return True
        if (platform == 'mac' and member == _API_ROOTS[platform] +
                'dist-electron/desktop-app/electron/runtime-generation-supervisor.js'):
            return True
        logical = member.removeprefix(_API_ROOTS[platform])
        if (logical == 'dist/aglit-web-push-sw.js'
                or re.fullmatch(r'dist/assets/[A-Za-z0-9_-]{1,128}\.js', logical)):
            return True
        if logical in {
                'dist-electron/desktop-app/standalone/mcp-stdio-server.bundle.js',
                'node_modules/@aglit-ai/public-api-client/dist/generated-routes.js',
                'node_modules/@aglit-ai/public-api-client/dist/index.js',
                'node_modules/@aglit-ai/public-api-client/dist/passkey-login.js',
                'node_modules/@aglit-ai/types/dist/generated/public-api-types.js',
                'node_modules/@aglit-ai/shared-ui/node_modules/@aglit-ai/types/dist/generated/public-api-types.js'}:
            return True
        return (_API_MODULE.fullmatch(logical) is not None
                and 'node_modules' not in logical.split('/'))

    def prove(self, member, body, start, end, category, platform):
        if (not self.applies(member, platform)
                or category != 'developer-profile' or type(body) is not bytes
                or not 0 < len(body) <= 64 * 1024**2
                or type(start) is not int or type(end) is not int
                or not 0 <= start < end <= len(body)):
            return None
        for quote in (b'"', b"'", b'`'):
            begin = body.rfind(quote, max(0, start - 1100), start)
            finish = body.find(quote, start, min(len(body), start + 1100))
            if begin < 0 or finish <= start:
                continue
            literal = body[begin + 1:finish]
            if literal not in self._routes:
                continue
            # No escape, interpolation, substring match or identifier wildcard.
            if b'\\' in literal or b'${' in literal:
                continue
            return {'role': 'complete-authored-api-route-literal',
                    'sourceCommit': self._source, 'catalogSha256': self._catalog,
                    'literalSha256': hashlib.sha256(literal).hexdigest(),
                    'start': start, 'end': end,
                    'maskStart': start, 'maskEnd': start + 1}
        return None
