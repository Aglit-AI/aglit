"""Source-bound sales anchors must not exempt neighboring private data."""
import importlib.util
import io
import pathlib
import unittest

ROOT = pathlib.Path(__file__).parent
spec = importlib.util.spec_from_file_location('release_scanner', ROOT / 'scan-github-release.py')
scanner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(scanner)
renderer = scanner.public_renderer

ACTION = b'href="mailto:sales@aglit.ai" onClick={followEnterpriseLink}>Contact sales</a>'
CONTACT = b'href="mailto:sales@aglit.ai" onClick={followEnterpriseLink}>sales@aglit.ai</a>'
COMPILED = (b'jsx(`a`,{className:p+` border`,href:`mailto:sales@aglit.ai`,onClick:r,children:`Contact sales`}),'
            b'jsx(`a`,{className:`underline`,href:`mailto:sales@aglit.ai`,onClick:r,children:`sales@aglit.ai`})')


def provenance(consumer, source=ACTION + CONTACT):
    blobs = {name: b'fixture' for name in renderer.SOURCE_PATHS}
    blobs.update({renderer.OPTIONAL_SOURCE_PATHS[2]: b'{}', consumer: source})
    return renderer.Provenance('a' * 40, blobs)


class SalesAnchorProvenanceTest(unittest.TestCase):
    def setUp(self):
        scanner.TARGET_PLATFORM = 'mac'
        scanner.configure_privacy({'version': 1, 'privateLiterals': ['never-publish-fixture']})
        self.member = 'Aglit AI.app/Contents/Resources/app.asar.unpacked/dist/assets/fixture.js'

    def inspect(self, body, member=None):
        result = scanner.inspect_owned_entry(member or self.member, io.BytesIO(body), len(body))
        return result if result is not None else scanner.scan_stream(io.BytesIO(body), len(body))

    def test_both_source_locations_and_compiler_quotes(self):
        for consumer in renderer.OPTIONAL_SOURCE_PATHS[3:5]:
            scanner.RENDERER_LITERAL_PROVENANCE = provenance(consumer)
            for quote in (b'`', b'"', b"'"):
                with self.subTest(consumer=consumer, quote=quote):
                    self.assertIsNotNone(self.inspect(COMPILED.replace(b'`', quote)))

    def test_unreviewed_context_and_neighboring_findings_still_reject(self):
        scanner.RENDERER_LITERAL_PROVENANCE = provenance(renderer.OPTIONAL_SOURCE_PATHS[4])
        for body in (COMPILED + b' private@example.invalid',
                     COMPILED + b' never-publish-fixture',
                     COMPILED.replace(b'Contact sales', b'Contact someone'),
                     COMPILED.replace(b'onClick:r,', b'onClick:r,extra:true,'),
                     COMPILED + b' sales@aglit.ai'):
            with self.subTest(body=body), self.assertRaises(scanner.Rejected):
                self.inspect(body)
        self.assertIsNone(scanner.inspect_owned_entry(
            'Aglit AI.app/Contents/Resources/unrelated.js', io.BytesIO(COMPILED), len(COMPILED)))

    def test_authored_expression_is_required(self):
        for source in (b'fixture', ACTION, CONTACT, (ACTION + CONTACT).replace(b'followEnterpriseLink', b'otherHandler')):
            scanner.RENDERER_LITERAL_PROVENANCE = provenance(renderer.OPTIONAL_SOURCE_PATHS[4], source)
            with self.subTest(source=source), self.assertRaises(scanner.Rejected):
                self.inspect(COMPILED)


class ParticipantPlaceholderProvenanceTest(unittest.TestCase):
    def test_exact_source_field_and_compiler_context(self):
        snippet = b'type="email" aria-label="Participant email" placeholder="allen@aglit.ai"'
        body = b'type:`email`,"aria-label":`Participant email`,placeholder:`allen@aglit.ai`,value:d'
        blobs = {name: b'fixture' for name in renderer.SOURCE_PATHS}
        name = renderer.OPTIONAL_SOURCE_PATHS[8]
        scanner.TARGET_PLATFORM = 'mac'
        scanner.configure_privacy({'version': 1, 'privateLiterals': ['never-publish-fixture']})
        member = 'dist/assets/fixture.js'
        for source in (snippet, b'fixture', snippet.replace(b'Participant email', b'Other email')):
            scanner.RENDERER_LITERAL_PROVENANCE = renderer.Provenance('a' * 40, {**blobs, name: source})
            for candidate in (body, body.replace(b'Participant email', b'Other email'),
                              body + b' private@example.invalid'):
                with self.subTest(source=source, candidate=candidate):
                    if source == snippet and candidate == body:
                        self.assertIsNotNone(scanner.inspect_owned_entry(member, io.BytesIO(candidate), len(candidate)))
                    else:
                        with self.assertRaises(scanner.Rejected):
                            result = scanner.inspect_owned_entry(member, io.BytesIO(candidate), len(candidate))
                            if result is None:
                                scanner.scan_stream(io.BytesIO(candidate), len(candidate))


if __name__ == '__main__':
    unittest.main()
