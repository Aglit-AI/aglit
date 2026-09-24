import pathlib, subprocess, tempfile, unittest

class SealedExtensionTest(unittest.TestCase):
    def test_delta_uses_sealed_extension_and_rejects_missing_manifest(self):
        source=pathlib.Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
        start=source.index('    bundled_chrome_extension_resources=')
        end=source.index('    (\n',start)
        block=source[start:end]
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp)
            raw=root/'repo/packages/chrome-extension';raw.mkdir(parents=True)
            (raw/'manifest.json').write_text('{"version":"1.2.60"}')
            sealed=root/'sealed/Contents/Resources/chrome-extension';sealed.mkdir(parents=True)
            (sealed/'manifest.json').write_text('{"version":"1.2.60.112"}')
            stage=root/'stage';stage.mkdir()
            env={'ROOT_DIR':str(root/'repo'),'SOURCE_APP':str(root/'sealed'),'runtime_delta_stage_root':str(stage),'bundled_chrome_extension_delta_entry':'extension'}
            result=subprocess.run(['bash','-ec',block],env=env,capture_output=True,text=True)
            self.assertEqual(result.returncode,0,result.stderr)
            self.assertEqual((stage/'extension/manifest.json').read_text(),(sealed/'manifest.json').read_text())
            (sealed/'manifest.json').unlink()
            result=subprocess.run(['bash','-ec',block],env=env,capture_output=True,text=True)
            self.assertNotEqual(result.returncode,0)
            self.assertIn('missing its Chrome extension manifest',result.stderr)

if __name__=='__main__':unittest.main()
