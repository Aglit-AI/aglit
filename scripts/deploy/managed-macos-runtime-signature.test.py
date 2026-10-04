"""Exercise sealed runtime transport; optional existing signed fixtures require no signing."""
import ast
import os
import pathlib
import re
import shlex
import shutil
import subprocess
import tempfile
import unittest

SOURCE = pathlib.Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
BLOCKS = [b for b in re.findall(r"<<'PY'\n(.*?)\nPY(?:\n|$)", SOURCE, re.S)
          if 'def build_http_signature_payload()' in b]


def build_archive(block, app, archive, *, sign=False, delta=True):
    tree = ast.parse(block)
    function = next(n for n in tree.body if isinstance(n, ast.FunctionDef)
                    and n.name == 'build_http_signature_payload')
    namespace = dict(os=os, host_payload_root=str(app.parent), host_payload_name=app.name,
                     http_signature_archive_path=str(archive), delta_unpacked_runtime_only=delta,
                     sign_staged_app=sign,
                     run=lambda args, **kw: subprocess.run(args, check=True, capture_output=True))
    exec(compile(ast.Module(body=[function], type_ignores=[]), '<signature-payload>', 'exec'), namespace)
    namespace['build_http_signature_payload']()


def apply_archive(block, app, archive, root, *, available=True, sign=False):
    fragment = re.search(r'  fetched_signature=0\n.*?(?=  # Preserve native/runtime subtrees)',
                         block, re.S).group()
    rendered = eval('f"""' + fragment + '"""', dict(q=shlex.quote, host_candidates='fixture', sign_staged_app=sign,
                                             http_signature_archive_name=archive.name))
    temp = root / 'incoming'
    temp.mkdir(exist_ok=True)
    preamble = '''set -e
curl() {
  if [ "$DOWNLOAD_AVAILABLE" != 1 ]; then return 1; fi
  case "$*" in *-fsIL*) return 0;; esac
  while [ "$#" -gt 0 ]; do
    if [ "$1" = -o ]; then cp "$TEST_ARCHIVE" "$2"; return; fi
    shift
  done
  return 1
}
'''
    env = dict(os.environ, target_app_path=str(app), temp_unpack_root=str(temp),
               host_candidates='fixture', http_port='1', TEST_ARCHIVE=str(archive),
               DOWNLOAD_AVAILABLE='1' if available else '0')
    return subprocess.run(['bash', '-c', preamble + rendered], env=env,
                          capture_output=True, text=True)


class RuntimeSignatureTransport(unittest.TestCase):
    def test_host_copy_transfers_matching_launcher_metadata_and_seal(self):
        fragment = SOURCE[SOURCE.index('    if [[ "$DELTA_UNPACKED_RUNTIME_ONLY" == "1" && -d "$SOURCE_APP/Contents/_CodeSignature"'):
                          SOURCE.index('    host_payload_executable_q=', SOURCE.index('Copying deployer-sealed CodeSignature'))]
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            source = root / 'Source App.app'
            host = root / 'Host App.app'
            for name in ['_CodeSignature/CodeResources', 'MacOS/Aglit AI', 'Info.plist']:
                p = source / 'Contents' / name
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text('sealed:' + name)
            rsync = root / 'rsync.py'
            rsync.write_text('import pathlib,shutil,shlex,sys\n'
                             'source=sys.argv[-2]; target=pathlib.Path(shlex.split(sys.argv[-1].split(":",1)[1])[0]); target.mkdir(parents=True,exist_ok=True)\n'
                             'if source.endswith("/"): shutil.copytree(source,target,dirs_exist_ok=True)\n'
                             'else: shutil.copy2(source,target/pathlib.Path(source).name)\n')
            preamble = 'shell_quote() { printf "%q" "$1"; }; run_host_shell() { bash -c "$1"; }; RSYNC_BASE_CMD=(python3 ' + shlex.quote(str(rsync)) + ')\n'
            env = dict(os.environ, SOURCE_APP=str(source), host_payload_app=str(host),
                       DELTA_UNPACKED_RUNTIME_ONLY='1', TAILSCALE_HOST='fixture')
            result = subprocess.run(['bash', '-ec', preamble + fragment], env=env,
                                    capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            for p in source.rglob('*'):
                if p.is_file(): self.assertEqual(p.read_bytes(), (host / p.relative_to(source)).read_bytes())

    def test_both_fanouts_reconstruct_complete_outer_closure(self):
        self.assertEqual(len(BLOCKS), 2)
        for block in BLOCKS:
            with tempfile.TemporaryDirectory() as tmp:
                root = pathlib.Path(tmp)
                source, stage, archive = root / 'Source.app', root / 'Stage.app', root / 'signature.tar'
                for name in ['_CodeSignature/CodeResources', 'MacOS/Aglit AI', 'Info.plist']:
                    for app, prefix in [(source, 'sealed'), (stage, 'old')]:
                        p = app / 'Contents' / name
                        p.parent.mkdir(parents=True, exist_ok=True)
                        p.write_text(prefix + name)
                build_archive(block, source, archive)
                result = apply_archive(block, stage, archive, root)
                self.assertEqual(result.returncode, 0, result.stderr)
                for p in source.rglob('*'):
                    if p.is_file(): self.assertEqual(p.read_bytes(), (stage / p.relative_to(source)).read_bytes())
                result = apply_archive(block, stage, archive, root, available=False)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('missing its signed outer closure', result.stderr)
                self.assertEqual(apply_archive(block, stage, archive, root, available=False, sign=True).returncode, 0)

    def test_no_sign_refuses_missing_seal_launcher_or_metadata(self):
        for block in BLOCKS:
            for missing in ['_CodeSignature/CodeResources', 'MacOS/Aglit AI', 'Info.plist']:
                with tempfile.TemporaryDirectory() as tmp:
                    root = pathlib.Path(tmp)
                    app, archive = root / 'App.app', root / 'signature.tar'
                    for name in ['_CodeSignature/CodeResources', 'MacOS/Aglit AI', 'Info.plist']:
                        p = app / 'Contents' / name
                        p.parent.mkdir(parents=True, exist_ok=True)
                        if name != missing: p.write_text(name)
                    archive.write_text('stale signature')
                    with self.assertRaisesRegex(RuntimeError, 'missing its signed outer closure'):
                        build_archive(block, app, archive)
                    self.assertFalse(archive.exists())
                    build_archive(block, app, archive, sign=True)
                    self.assertFalse(archive.exists())
                    build_archive(block, app, archive, delta=False)
                    self.assertFalse(archive.exists())

    @unittest.skipUnless(os.environ.get('AGLIT_SIGNED_DELTA_SOURCE'), 'existing signed fixtures not supplied')
    def test_existing_signed_fixture_fails_before_and_verifies_after_transport(self):
        source = pathlib.Path(os.environ['AGLIT_SIGNED_DELTA_SOURCE'])
        baseline = pathlib.Path(os.environ['AGLIT_SIGNED_DELTA_BASELINE'])
        for block in BLOCKS:
            with tempfile.TemporaryDirectory(prefix='aglit-signed-delta-') as tmp:
                root = pathlib.Path(tmp)
                stage, archive = root / 'Aglit AI.app', root / 'signature.tar'
                subprocess.run(['cp', '-cR', str(source), str(stage)], check=True)
                shutil.copy2(baseline / 'Contents/MacOS/Aglit AI', stage / 'Contents/MacOS/Aglit AI')
                before = subprocess.run(['codesign', '--verify', '--deep', '--strict', str(stage)], capture_output=True, text=True)
                self.assertNotEqual(before.returncode, 0)
                self.assertIn('invalid resource directory', before.stderr)
                build_archive(block, source, archive)
                result = apply_archive(block, stage, archive, root)
                self.assertEqual(result.returncode, 0, result.stderr)
                after = subprocess.run(['codesign', '--verify', '--deep', '--strict', str(stage)], capture_output=True, text=True)
                self.assertEqual(after.returncode, 0, after.stderr)
                # Exercise the adapter's final staged gate as well as the transfer itself.
                tree = ast.parse(block)
                function = next(n for n in tree.body if isinstance(n, ast.FunctionDef)
                                and n.name == 'verify_staged_app_bundle')
                namespace = dict(q=shlex.quote, sign_staged_app=False,
                                 tart_shell=lambda vm, command, **kw: subprocess.run(
                                     ['bash', '-ec', command], check=True, capture_output=True))
                exec(compile(ast.Module(body=[function], type_ignores=[]), '<staged-gate>', 'exec'), namespace)
                namespace['verify_staged_app_bundle']('fixture', str(stage))
                for option in [['-d', '-r-'], ['-d', '--entitlements', ':-']]:
                    expected = subprocess.run(['codesign', *option, str(source)], capture_output=True, check=True).stdout
                    actual = subprocess.run(['codesign', *option, str(stage)], capture_output=True, check=True).stdout
                    self.assertEqual(actual, expected)
                # The fix copies existing sealed bytes; it never creates a signature.
                self.assertEqual((stage / 'Contents/MacOS/Aglit AI').read_bytes(),
                                 (source / 'Contents/MacOS/Aglit AI').read_bytes())


if __name__ == '__main__':
    unittest.main()
