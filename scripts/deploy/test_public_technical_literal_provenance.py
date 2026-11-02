"""Exercise proof construction with actual immutable repository source blobs."""
import importlib.util
import pathlib
import subprocess
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('technical_proof', pathlib.Path(__file__).with_name('public_technical_literal_provenance.py'))
proof = importlib.util.module_from_spec(spec)
spec.loader.exec_module(proof)


class OptionalTechnicalSourceTest(unittest.TestCase):
    def test_exact_optional_source_and_absent_or_changed_expression(self):
        source = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip()
        blob = lambda name: subprocess.check_output(['git', 'show', source + ':' + name], cwd=ROOT)
        required = {name: blob(name) for name in proof.SOURCE_PATHS}
        role = 'managed-invitation-manager-alias-template'
        self.assertFalse(any(rule['role'] == role for rule in proof.Provenance(source, required)._rules))
        complete = {**required, **{name: blob(name) for name in proof.OPTIONAL_SOURCE_PATHS}}
        rule = next(rule for rule in proof.Provenance(source, complete)._rules if rule['role'] == role)
        changed = {**complete, rule['sourcePath']: complete[rule['sourcePath']].replace(rule['_snippet'], b'changed-fixture')}
        self.assertFalse(any(rule['role'] == role for rule in proof.Provenance(source, changed)._rules))
        with self.assertRaises(ValueError):
            proof.Provenance(source, {**complete, 'unknown-source': b'fixture'})
        with self.assertRaises(ValueError):
            proof.Provenance(source, {name: body for name, body in complete.items() if name != proof.SOURCE_PATHS[0]})


class VendorDsnSourceTest(unittest.TestCase):
    def test_exact_vendor_dsn_only_and_all_other_findings_reject(self):
        import io
        spec = importlib.util.spec_from_file_location('release_scanner', pathlib.Path(__file__).with_name('scan-github-release.py'))
        scanner = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(scanner)
        source = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip()
        blobs = {name: subprocess.check_output(['git', 'show', source + ':' + name], cwd=ROOT)
                 for name in proof.SOURCE_PATHS + proof.OPTIONAL_SOURCE_PATHS}
        scanner.TARGET_PLATFORM = 'mac'
        scanner.configure_privacy({'version': 1, 'privateLiterals': ['never-publish-fixture']})
        scanner.TECHNICAL_LITERAL_PROVENANCE = proof.Provenance(source, blobs)
        for leaf in ('codex-background.js', 'chunks/sentry-DA6_M-2w.js'):
            body = blobs['packages/chrome-extension/' + leaf]
            member = 'Aglit AI.app/Contents/Resources/chrome-extension/' + leaf
            self.assertIsNotNone(scanner.inspect_owned_entry(member, io.BytesIO(body), len(body)))
            rule = next(rule for rule in scanner.TECHNICAL_LITERAL_PROVENANCE._rules
                        if rule['sourcePath'] == 'packages/chrome-extension/' + leaf)
            changed = body.replace(rule['_context'], rule['_context'].replace(b'https://', b'https://changed-'))
            for candidate in (changed, body + b' fixture@example.invalid', body + b' never-publish-fixture',
                              body + b' https://private:fixture@example.invalid/path'):
                with self.assertRaises(scanner.Rejected):
                    scanner.inspect_owned_entry(member, io.BytesIO(candidate), len(candidate))
            self.assertIsNone(scanner.inspect_owned_entry('Aglit AI.app/Contents/Resources/unrelated.js', io.BytesIO(body), len(body)))

class ManagedInvitationSourceTest(unittest.TestCase):
    def test_measured_supervisor_expression_only(self):
        source = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip()
        blobs = {name: subprocess.check_output(['git', 'show', source + ':' + name], cwd=ROOT)
                 for name in proof.SOURCE_PATHS + proof.OPTIONAL_SOURCE_PATHS}
        provenance = proof.Provenance(source, blobs)
        rule = next(rule for rule in provenance._rules if rule['role'] == 'managed-invitation-manager-alias-template')
        body = rule['_context']
        start = rule['matchOffset']
        end = start + rule['matchBytes']
        member = 'Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/electron/runtime-generation-supervisor.js'
        self.assertIsNotNone(provenance.prove(member, body, start, end, 'email-address', 'mac'))
        self.assertIsNone(provenance.prove(member, body.replace(b'toLowerCase', b'changedCase'), start, end, 'email-address', 'mac'))
        self.assertIsNone(provenance.prove('Contents/Resources/unrelated.js', body, start, end, 'email-address', 'mac'))


class MovedRendererSourceTest(unittest.TestCase):
    def test_exact_legacy_or_moved_subscription_consumer(self):
        spec = importlib.util.spec_from_file_location('renderer_proof', pathlib.Path(__file__).with_name('public_renderer_literal_provenance.py'))
        renderer = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(renderer)
        source = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip()
        blobs = {}
        for name in renderer.SOURCE_PATHS + renderer.OPTIONAL_SOURCE_PATHS:
            result = subprocess.run(['git', 'show', source + ':' + name], cwd=ROOT, capture_output=True)
            if result.returncode == 0:
                blobs[name] = result.stdout
        old, moved = renderer.OPTIONAL_SOURCE_PATHS[3:]
        self.assertTrue(renderer.Provenance(source, blobs)._subscription_contact)
        consumer = moved if moved in blobs else old
        alternate = old if consumer == moved else moved
        legacy = {**blobs, alternate: blobs[consumer]}
        del legacy[consumer]
        self.assertTrue(renderer.Provenance(source, legacy)._subscription_contact)
        with self.assertRaises(ValueError):
            renderer.Provenance(source, {**blobs, alternate: blobs[consumer]})
        changed = {**blobs, consumer: blobs[consumer].replace(renderer._SUBSCRIPTION_IMPORT, b'changed-fixture')}
        self.assertFalse(renderer.Provenance(source, changed)._subscription_contact)


if __name__ == '__main__':
    unittest.main()
