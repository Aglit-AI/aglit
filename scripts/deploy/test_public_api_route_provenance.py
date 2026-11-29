"""Regression tests for complete authored API-route literals in release members.

The Mac Production release scan treats `/users/<name>/` as a developer home
directory. Desktop API modules may ship `/api/users/me/...` only as a complete
route literal declared in the exact release OpenAPI schemas. A route prefix
joined with a runtime value is not admitted, and a real home path is never
masked by this proof.
"""
import importlib.util
import json
import pathlib
import re
import unittest

HERE = pathlib.Path(__file__).resolve().parent
REPO = HERE.parents[1]


def _load(name, file):
    spec = importlib.util.spec_from_file_location(name, HERE / file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


routes = _load('release_public_api_routes_test', 'public_api_route_provenance.py')
SOURCE = 'a' * 40
MEMBER = 'dist-electron/desktop-app/api/src/services/devices/project-smb-session.js'
DEVELOPER_PROFILE = re.compile(rb'(?:/Users/|/home/|[A-Z]:\\Users\\)[^\s/\\"\'<>]{1,128}[\\/]', re.I)
LITERAL = re.compile(r"""(['"`])((?:/api)?/users/[^'"`\\\n$]*)\1""", re.I)
COMMENT_LINE = re.compile(r'^[ \t]*(?://|/?\*)[^\n]*', re.M)


def _provenance():
    return routes.Provenance(SOURCE, {name: (REPO / name).read_bytes() for name in routes.SOURCE_PATHS})


def _findings(body):
    return [(m.start(), m.end()) for m in DEVELOPER_PROFILE.finditer(body)]


class PublicApiRouteProvenanceTest(unittest.TestCase):
    def setUp(self):
        self.proof = _provenance()

    def prove_all(self, body, member=MEMBER):
        return [self.proof.prove(member, body, start, end, 'developer-profile', 'mac')
                for start, end in _findings(body)]

    def test_route_prefix_concatenation_is_not_admitted(self):
        # The 0dfbe8e4 build shipped this shape and Mac Production rejected it.
        body = b'const p=new URL("/api/users/me/project-devices/"+encodeURIComponent(c),(0,r.getPublicApiBaseUrl)());'
        self.assertEqual(len(_findings(body)), 1)
        self.assertEqual(self.prove_all(body), [None])

    def test_complete_authored_route_literal_is_admitted(self):
        body = (b'const r="/api/users/me/project-devices/:deviceId".replace(":deviceId",()=>encodeURIComponent(c)),'
                b'p=new URL(r,(0,o.getPublicApiBaseUrl)());')
        proofs = self.prove_all(body)
        self.assertEqual(len(proofs), 1)
        self.assertEqual(proofs[0]['role'], 'complete-authored-api-route-literal')

    def test_real_home_paths_stay_rejected_in_the_same_member(self):
        for body in (b'const h="/Users/alice/Library/Application Support/x";',
                     b"const h='/Users/me/project-devices/:deviceId/../../.ssh';",
                     b'const h=`/api/users/me/project-devices/${id}`;',
                     b'const h="/home/alice/project-devices/:deviceId";'):
            with self.subTest(body=body):
                self.assertTrue(_findings(body))
                self.assertEqual(set(map(type, self.prove_all(body))), {type(None)})

    def test_route_proof_applies_only_to_desktop_api_members(self):
        body = b'"/api/users/me/project-devices/:deviceId"'
        start, end = _findings(body)[0]
        self.assertIsNone(self.proof.prove('node_modules/x/index.js', body, start, end, 'developer-profile', 'mac'))
        self.assertIsNone(self.proof.prove(MEMBER, body, start, end, 'email-address', 'mac'))

    def test_desktop_api_user_route_literals_are_complete_or_reviewed(self):
        # Catch a new `/users/<x>/` prefix before it reaches the Production scan.
        reviewed = json.loads((HERE / 'public-technical-literal-provenance.json').read_text())['rules']
        snippets = {}
        for rule in reviewed:
            snippets.setdefault(rule['sourcePath'], []).append(rule['sourceSnippet'])
        allowed = {route.decode() for route in self.proof._routes}
        failures = []
        root = REPO / 'packages/desktop-app/api/src'
        for file in sorted(root.rglob('*.ts')):
            if re.search(r'\.(?:test|spec|unit\.test)\.ts\Z', file.name) or '__tests__' in file.parts:
                continue
            relative = file.relative_to(REPO).as_posix()
            # Comment-only lines never reach the minified release member.
            text = COMMENT_LINE.sub('', file.read_text(encoding='utf-8'))
            for match in LITERAL.finditer(text):
                literal = match.group(2)
                if not DEVELOPER_PROFILE.search(literal.encode()):
                    continue
                if literal in allowed or any(literal in snippet for snippet in snippets.get(relative, ())):
                    continue
                failures.append(f'{relative}: {literal}')
        self.assertEqual(failures, [])

    def test_project_smb_session_ships_only_the_complete_route(self):
        text = (REPO / 'packages/desktop-app/api/src/services/devices/project-smb-session.ts').read_text()
        self.assertIn("'/api/users/me/project-devices/:deviceId'", text)
        self.assertNotIn("'/api/users/me/project-devices/' +", text)


if __name__ == '__main__':
    unittest.main()
