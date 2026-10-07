import pathlib, re, shlex, subprocess, tempfile, unittest

SOURCE = pathlib.Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
HELPERS = re.findall(r'(def normalize_guest_staged_bundle\(.*?)(?=def guest_free_kib)', SOURCE, re.S)

class StageNameTests(unittest.TestCase):
    def run_case(self, name, destination=None):
        for helper in HELPERS:
            with self.subTest(transport=HELPERS.index(helper)), tempfile.TemporaryDirectory() as directory:
                root = pathlib.Path(directory)
                source = root / name
                source.mkdir()
                (source / 'signed-resource').write_bytes(b'exact sealed bytes')
                candidate = root / 'Aglit AI.app'
                if destination == 'directory':
                    candidate.mkdir()
                    (candidate / 'retained').write_bytes(b'keep existing')
                elif destination == 'symlink':
                    candidate.symlink_to(root / 'missing-target')
                commands = []
                def execute(vm, command, timeout):
                    commands.append(command)
                    return subprocess.run(['/bin/sh', '-c', command], check=True, capture_output=True, timeout=timeout)
                namespace = {'os': __import__('os'), 'q': shlex.quote, 'tart_shell': execute, 'host_payload_name': name}
                exec(helper, namespace)
                normalize = namespace['normalize_guest_staged_bundle']
                if destination:
                    with self.assertRaises(subprocess.CalledProcessError):
                        normalize('fixture-guest', directory)
                    self.assertEqual((source / 'signed-resource').read_bytes(), b'exact sealed bytes')
                    if destination == 'directory':
                        self.assertEqual((candidate / 'retained').read_bytes(), b'keep existing')
                    else:
                        self.assertTrue(candidate.is_symlink())
                else:
                    normalize('fixture-guest', directory)
                    self.assertEqual((candidate / 'signed-resource').read_bytes(), b'exact sealed bytes')
                    if name == 'Aglit AI.app':
                        self.assertEqual(commands, [])
                    else:
                        self.assertFalse(source.exists())

    def test_sealed_name_is_ready_for_canonical_validation(self):
        self.run_case('Aglit AI.sealed.app')
    def test_canonical_name_is_preserved(self):
        self.run_case('Aglit AI.app')
    def test_other_signed_bundle_name_is_supported(self):
        self.run_case('Aglit AI.release.app')
    def test_existing_candidate_is_preserved(self):
        self.run_case('Aglit AI.sealed.app', 'directory')
    def test_dangling_candidate_symlink_is_preserved(self):
        self.run_case('Aglit AI.sealed.app', 'symlink')

if __name__ == '__main__':
    if len(HELPERS) != 2:
        raise RuntimeError('Both managed transport implementations must be exercised')
    unittest.main()
