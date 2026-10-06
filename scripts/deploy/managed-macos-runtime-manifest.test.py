"""Native manifest validation must leave deployer-sealed build metadata untouched."""
import ast
import hashlib
import json
import os
import pathlib
import re
import shlex
import shutil
import subprocess
import tarfile
import tempfile
import unittest

SOURCE = pathlib.Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
BLOCKS = [b for b in re.findall(r"<<'PY'\n(.*?)\nPY(?:\n|$)", SOURCE, re.S)
          if 'def build_http_signature_payload()' in b]
NATIVE_PATHS = ['bin/screen-capture-helper', 'bin/screen-capture-helper.app/Contents/MacOS/screen-capture-helper']


def native_script(block):
    raw = re.search(r"<<'AGLIT_NATIVE_MANIFEST_PY'\n(.*?)\nAGLIT_NATIVE_MANIFEST_PY", block, re.S).group(1)
    return eval('f"""' + raw + '"""')


def fixture(root):
    entries = []
    for name in NATIVE_PATHS:
        p = root / name
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(('native-' + name).encode())
        entries.append(dict(path=name, sha256=hashlib.sha256(p.read_bytes()).hexdigest(), bytes=p.stat().st_size))
    # Deliberately noncanonical formatting and order are still part of the signed artifact.
    manifest = root / 'build-info.json'
    data = dict(fingerprint='preserve', gitCommit='exact-source', files=[dict(path='z.js', sha256='unchanged'), *reversed(entries)])
    manifest.write_text(json.dumps(data, indent='\t') + '\n\n')
    return manifest, data


class SealedNativeManifest(unittest.TestCase):
    def test_host_archives_current_shared_types_in_both_fanouts(self):
        self.assertEqual(len(BLOCKS), 2)
        for index, block in enumerate(BLOCKS):
            with self.subTest(fanout=index), tempfile.TemporaryDirectory() as tmp:
                root = pathlib.Path(tmp)
                app = root / 'Source.app'
                runtime = app / 'Contents/Resources/app.asar.unpacked'
                (runtime / 'dist-electron').mkdir(parents=True)
                (runtime / 'dist-electron/main.js').write_text('current runtime')
                (app / 'Contents/Frameworks').mkdir()
                types = runtime / 'node_modules/@aglit-ai/types'
                (types / 'dist').mkdir(parents=True)
                (types / 'package.json').write_text('{"name":"@aglit-ai/types"}')
                (types / 'dist/index.js').write_bytes(b'current shared contract')
                archive = root / 'runtime.tar'
                namespace = dict(
                    os=os, shutil=shutil, host_payload_root=str(root), host_payload_name=app.name,
                    http_payload_dir=str(root / 'payload'), http_unpack_archive_path=str(archive),
                    http_frameworks_archive_path=str(root / 'frameworks.tar'),
                    http_archive_path=str(root / 'full.tar'), deploy_temp_suffix='fixture',
                    delta_js_only=False, delta_unpacked_runtime_only=True,
                    resolve_host_runtime_root=lambda: str(runtime),
                    build_http_signature_payload=lambda: None,
                    run=lambda args, **kw: subprocess.run(args, check=True, capture_output=True),
                )
                function = next(n for n in ast.parse(block).body
                                if isinstance(n, ast.FunctionDef) and n.name == 'build_http_payload')
                exec(compile(ast.Module(body=[function], type_ignores=[]), '<runtime-payload>', 'exec'), namespace)
                namespace['build_http_payload']()
                with tarfile.open(archive) as payload:
                    self.assertEqual(payload.extractfile('node_modules/@aglit-ai/types/dist/index.js').read(),
                                     b'current shared contract')
                    self.assertEqual(payload.extractfile('node_modules/@aglit-ai/types/package.json').read(),
                                     (types / 'package.json').read_bytes())
                shutil.rmtree(types)
                with self.assertRaisesRegex(RuntimeError, 'missing its current shared types package'):
                    namespace['build_http_payload']()
                self.assertFalse(archive.exists(), 'Missing contract must not retain a stale archive')

    def test_no_sign_preserves_exact_bytes_in_both_fanouts(self):
        self.assertEqual(len(BLOCKS), 2)
        for block in BLOCKS:
            with tempfile.TemporaryDirectory() as tmp:
                root = pathlib.Path(tmp)
                manifest, _ = fixture(root)
                before = manifest.read_bytes()
                subprocess.run(['python3', '-c', native_script(block), str(manifest), str(root), '0'], check=True, capture_output=True)
                self.assertEqual(manifest.read_bytes(), before)
                self.assertFalse(manifest.with_name('build-info.json.native-artifacts.tmp').exists())

    def test_no_sign_native_mismatch_fails_without_mutating_metadata(self):
        for block in BLOCKS:
            for mismatch in ['hash', 'size', 'missing', 'duplicate', 'artifact']:
                with self.subTest(mismatch=mismatch), tempfile.TemporaryDirectory() as tmp:
                    root = pathlib.Path(tmp)
                    manifest, data = fixture(root)
                    native = data['files'][-1]
                    if mismatch == 'hash': native['sha256'] = '0' * 64
                    if mismatch == 'size': native['bytes'] += 1
                    if mismatch == 'missing': data['files'].remove(native)
                    if mismatch == 'duplicate': data['files'].append(dict(native))
                    if mismatch == 'artifact': (root / native['path']).write_bytes(b'changed native bytes')
                    manifest.write_text(json.dumps(data))
                    before = manifest.read_bytes()
                    result = subprocess.run(['python3', '-c', native_script(block), str(manifest), str(root), '0'], capture_output=True, text=True)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn('Sealed native artifact manifest mismatch', result.stderr)
                    self.assertEqual(manifest.read_bytes(), before)
                    self.assertFalse(manifest.with_name('build-info.json.native-artifacts.tmp').exists())

    def test_guest_signing_mode_still_rebinds_native_entries(self):
        for block in BLOCKS:
            with tempfile.TemporaryDirectory() as tmp:
                root = pathlib.Path(tmp)
                manifest, data = fixture(root)
                data['files'][-1]['sha256'] = 'stale'
                manifest.write_text(json.dumps(data))
                subprocess.run(['python3', '-c', native_script(block), str(manifest), str(root), '1'], check=True, capture_output=True)
                after = json.loads(manifest.read_text())
                self.assertEqual(after['fingerprint'], 'preserve')
                self.assertEqual(after['gitCommit'], 'exact-source')
                for name in NATIVE_PATHS:
                    entry = next(x for x in after['files'] if x['path'] == name)
                    self.assertEqual(entry['sha256'], hashlib.sha256((root / name).read_bytes()).hexdigest())
                self.assertEqual(after['files'], sorted(after['files'], key=lambda x: x['path']))

    @unittest.skipUnless(os.environ.get('AGLIT_SIGNED_DELTA_NATIVE_BASELINE'), 'existing signed/native fixtures not supplied')
    def test_full_runtime_reconstruction_keeps_sealed_metadata_and_verifies(self):
        source = pathlib.Path(os.environ['AGLIT_SIGNED_DELTA_SOURCE'])
        baseline = pathlib.Path(os.environ['AGLIT_SIGNED_DELTA_BASELINE'])
        native = pathlib.Path(os.environ['AGLIT_SIGNED_DELTA_NATIVE_BASELINE'])
        resources = source / 'Contents/Resources'
        unpacked = resources / 'app.asar.unpacked'
        curl = '''
curl() {
  out_file=""; head_only=0
  while [ "$#" -gt 0 ]; do
    case "$1" in
      -o) shift; out_file="$1";;
      *-fsIL*) head_only=1;;
      http://*) payload_name="${1##*/}";;
    esac
    shift
  done
  test -f "$FIXTURE_PAYLOAD_DIR/$payload_name" || return 1
  if [ "$head_only" = 1 ]; then return 0; fi
  test -n "$out_file" || return 1
  cp "$FIXTURE_PAYLOAD_DIR/$payload_name" "$out_file"
}
'''
        with tempfile.TemporaryDirectory(prefix='aglit-full-signed-runtime-') as tmp:
            root = pathlib.Path(tmp)
            entries = [(name, unpacked / name) for name in ['dist-electron', 'dist', 'node_modules/@openai/codex', 'node_modules/@aglit-ai/sdk', 'node_modules/@aglit-ai/types', 'node_modules/node-pty']]
            entries += [('node_modules/@openai/' + p.name, p) for p in (unpacked / 'node_modules/@openai').glob('codex-darwin-*')]
            entries += [('__aglit_bundled_workspaces-fixture', resources / 'workspaces'), ('__aglit_action_tools-fixture', resources / 'action-tools'), ('__aglit_chrome_extension-fixture', resources / 'chrome-extension')]
            with tarfile.open(root / 'runtime.tar', 'w') as archive:
                for name, p in entries:
                    if p.exists(): archive.add(p, arcname=name)
            with tarfile.open(root / 'frameworks.tar', 'w') as archive:
                for p in (source / 'Contents/Frameworks').glob('libvips-cpp*.dylib'): archive.add(p, arcname=p.name)
            for index, block in enumerate(BLOCKS):
                with self.subTest(fanout=index):
                    app = root / ('fanout' + str(index)) / 'Aglit AI.app'
                    app.parent.mkdir()
                    subprocess.run(['cp', '-cR', str(baseline), str(app)], check=True)
                    for relative in ['dist-electron/desktop-app/bin', 'bin', 'dist-electron/desktop-app/scripts/vendor']:
                        p, target = native / relative, app / 'Contents/Resources/app.asar.unpacked' / relative
                        if p.exists():
                            if target.exists(): shutil.rmtree(target)
                            target.parent.mkdir(parents=True, exist_ok=True)
                            subprocess.run(['cp', '-cR', str(p), str(target)], check=True)
                    def tart_shell(vm, command, **kw):
                        if str(app) not in command: raise RuntimeError('No owned fixture stage path')
                        # Scheduling policy is operational, not part of this filesystem/signature fixture.
                        # Keep the transport and every validation command intact without throttling local I/O.
                        command = command.replace('/usr/bin/renice 15 -p $$ >/dev/null 2>&1 || true', ':')
                        command = command.replace('/usr/sbin/taskpolicy -b -p $$ >/dev/null 2>&1 || true', ':')
                        result = subprocess.run(['bash', '-ec', curl + command], env=dict(os.environ, FIXTURE_PAYLOAD_DIR=str(root)), capture_output=True, timeout=600)
                        if result.returncode:
                            diagnosis = subprocess.run(['codesign', '--verify', '--deep', '--strict', '--verbose=6', str(app)], capture_output=True, timeout=120)
                            raise RuntimeError('Actual adapter fixture failed: ' + result.stderr.decode(errors='replace')[-12000:] + '\n' + diagnosis.stderr.decode(errors='replace')[-16000:])
                        return result
                    namespace = dict(os=os, q=shlex.quote, run=lambda args, **kw: subprocess.run(args, check=True, capture_output=True), tart_shell=tart_shell,
                                     resolve_http_gateway_candidates=lambda vm: ['fixture'], host_payload_root=str(source.parent), host_payload_name=source.name,
                                     delta_unpacked_runtime_only=True, sign_staged_app=False, http_signature_archive_path=str(root / 'signature.tar'),
                                     http_signature_archive_name='signature.tar', http_unpack_archive_name='runtime.tar', http_frameworks_archive_name='frameworks.tar')
                    for fn in ast.parse(block).body:
                        if isinstance(fn, ast.FunctionDef) and fn.name in ['build_http_signature_payload', 'patch_guest_staged_app', 'finalize_guest_asar_patch', 'verify_staged_app_bundle']:
                            exec(compile(ast.Module(body=[fn], type_ignores=[]), '<full-runtime-adapter>', 'exec'), namespace)
                    namespace['build_http_signature_payload']()
                    backups = namespace['patch_guest_staged_app']('fixture', str(app), 1, 'ownedfixture')
                    namespace['finalize_guest_asar_patch']('fixture', *backups)
                    expected = unpacked / 'dist-electron/desktop-app/build-info.json'
                    actual = app / 'Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/build-info.json'
                    self.assertEqual(actual.read_bytes(), expected.read_bytes())
                    namespace['verify_staged_app_bundle']('fixture', str(app))
                    subprocess.run(['codesign', '--verify', '--deep', '--strict', str(app)], capture_output=True, check=True)
                    shutil.rmtree(app.parent)


if __name__ == '__main__':
    unittest.main()
