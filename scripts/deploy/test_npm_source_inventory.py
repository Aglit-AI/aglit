"""Exercise the complete privacy scanner against the publisher's actual inventory."""
import gzip
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
SCANNER = HERE / 'scan-npm-release.py'
spec = importlib.util.spec_from_file_location('cli_scanner', SCANNER)
policy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(policy)
PRIVATE = 'fixture-person@example.invalid'
NEW_FILES = {'package/src/devices.cjs', 'package/src/screen-control.cjs',
             'package/src/screen-control-identity.cjs'}


class SourceInventoryTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        script = r'''
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {createRequire}=require('node:module'),file=process.argv[1],fixture={exports:{}};
vm.runInNewContext(fs.readFileSync(file,'utf8')+'\nmodule.exports.inventory=sourceFiles;',
 {module:fixture,exports:fixture.exports,__dirname:path.dirname(file),__filename:file,process,Buffer,console,require:createRequire(file)});
console.log(JSON.stringify(fixture.exports.inventory(undefined, true).map(name=>'package/'+name).sort()));
'''
        result = subprocess.run(['node', '-e', script, str(HERE / 'npm-package-release.cjs')],
                                capture_output=True, text=True, timeout=15, check=True)
        cls.members = json.loads(result.stdout)
        assert NEW_FILES <= set(cls.members)

    def scan(self, declared, actual=None, private=False, staging=False, bad_pin=False, licensed=False,
             license_text=None, readme_text=None):
        manifest = {'name': '@aglit-ai/cli', 'version': '1.2.3'}
        if licensed:
            manifest['license'] = 'SEE LICENSE IN LICENSE'
        if staging:
            manifest.update(version='1.2.3-staging.012345abcdef.darwin-arm64',
                            bin={'aglit-staging': 'bin/aglit.cjs'}, os=['darwin'], cpu=['arm64'],
                            aglitDesktopRuntimeEnvironmentsVersion=1,
                            aglitDesktopRuntimeEnvironments={'staging': {'darwin-arm64':
                                'foreign-runtime' if bad_pin else '1.2.3-runtime.darwin-arm64.environment-staging'}})
        raw = io.BytesIO()
        with tarfile.open(fileobj=raw, mode='w', format=tarfile.USTAR_FORMAT) as archive:
            for name in sorted(set(declared if actual is None else actual)):
                content = b'module.exports = {};\n'
                if name == 'package/package.json':
                    content = json.dumps(manifest).encode()
                elif name == 'package/LICENSE' and license_text is not None:
                    content = license_text
                elif name == 'package/README.md' and readme_text is not None:
                    content = readme_text
                elif name == 'package/README.md':
                    content = (PRIVATE if private else 'Public fixture').encode()
                elif name == 'package/src/updates.cjs':
                    content = b'const need=()=>{},value={};\n' + policy.PUBLIC_PUBLISHER_CHECK + b' true);\n'
                info = tarfile.TarInfo(name)
                info.size, info.mode, info.mtime = len(content), 0o644, 0
                archive.addfile(info, io.BytesIO(content))
        request = {'kind': 'aglit-cli-scan-input-v1', 'privacyPolicy':
                   {'version': 1, 'privateLiterals': [PRIVATE]}, 'cliMembers': sorted(declared)}
        with tempfile.TemporaryDirectory(prefix='aglit-cli-inventory-test-') as directory:
            artifact = Path(directory) / 'fixture.tgz'
            artifact.write_bytes(gzip.compress(raw.getvalue(), mtime=0))
            return subprocess.run([sys.executable, str(SCANNER), str(artifact)],
                                  input=json.dumps(request), capture_output=True, text=True, timeout=15)

    def test_current_publisher_inventory_scans_as_one_complete_archive(self):
        result = self.scan(self.members)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)['members'], self.members)

    def test_actual_package_preparation_resolves_all_current_local_imports(self):
        script = r'''
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {createRequire}=require('node:module'),file=process.argv[1],fixture={exports:{}};
vm.runInNewContext(fs.readFileSync(file,'utf8'),
 {module:fixture,exports:fixture.exports,__dirname:path.dirname(file),__filename:file,process,Buffer,console,performance,require:createRequire(file)});
fixture.exports.prepare(fs.realpathSync(process.argv[2]),{bootstrap:true});
'''
        with tempfile.TemporaryDirectory(prefix='aglit-cli-closure-test-') as directory:
            result = subprocess.run(['node', '-e', script, str(HERE / 'npm-package-release.cjs'), directory],
                                    capture_output=True, text=True, timeout=30)
            self.assertEqual(result.returncode, 0, result.stderr)
            source = HERE.parents[1] / 'packages/cli/src/management.cjs'
            self.assertEqual((Path(directory) / 'src/management.cjs').read_bytes(), source.read_bytes())

    def test_license_reference_requires_the_license_in_the_archive(self):
        legacy = policy.MEMBERS
        result = self.scan(legacy, licensed=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('npm-license-missing', result.stderr)
        result = self.scan(legacy | {'package/LICENSE'}, licensed=True)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_prior_screen_control_cohort_without_management_remains_accepted(self):
        self.assertIn('package/src/management.cjs', self.members)
        result = self.scan(policy.MEMBERS | policy._STAGING_RECOVERY | policy._SCREEN_CONTROL)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_all_preexisting_closed_cohorts_remain_accepted(self):
        cohorts = (policy._BASE, policy._BASE | policy._STARTUP, policy._LEGACY,
                   policy.MEMBERS, policy.MEMBERS | policy._STAGING_RECOVERY)
        for cohort in cohorts:
            with self.subTest(members=len(cohort)):
                result = self.scan(cohort)
                self.assertEqual(result.returncode, 0, result.stderr)

    def test_incomplete_new_cohort_is_rejected(self):
        for missing in NEW_FILES:
            with self.subTest(missing=missing):
                result = self.scan(set(self.members) - {missing})
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('npm-source-inventory', result.stderr)

    def test_unknown_and_duplicate_inventory_members_are_rejected(self):
        for declared in (self.members + ['package/src/unknown.cjs'], self.members + [self.members[-1]]):
            result = self.scan(declared)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('npm-source-inventory', result.stderr)

    def test_undeclared_archive_member_is_rejected(self):
        result = self.scan(self.members, actual=self.members + ['package/src/unknown.cjs'])
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('npm-member-inventory', result.stderr)

    def test_private_payload_is_still_rejected(self):
        result = self.scan(self.members, private=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('private-identity', result.stderr)

    def test_public_license_contact_is_allowed_only_in_its_notice(self):
        members = set(self.members) | {'package/LICENSE'}
        notice = policy.PUBLIC_LICENSE_CONTACT + b'\n'
        result = self.scan(members, licensed=True, license_text=notice)
        self.assertEqual(result.returncode, 0, result.stderr)
        for fixture in ({'license_text': notice + b'someone@example.com\n'},
                        {'license_text': notice, 'readme_text': notice}):
            with self.subTest(fixture=fixture):
                result = self.scan(members, licensed=True, **fixture)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('email-address', result.stderr)

    def test_staging_runtime_pin_validation_is_unchanged(self):
        result = self.scan(self.members, staging=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        result = self.scan(self.members, staging=True, bad_pin=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('npm-staging-only-runtime-coordinates', result.stderr)


if __name__ == '__main__':
    unittest.main(verbosity=2)
