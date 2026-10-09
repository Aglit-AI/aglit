import base64
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest import mock

spec = importlib.util.spec_from_file_location('stream_import', Path(__file__).with_name('mac-stream-import.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

FAKE_TART = '''#!/usr/bin/env python3
import base64,json,os,sys
from pathlib import Path
root=Path(os.environ.get('TART_HOME',os.environ['TEST_REAL_TART_HOME']))
if sys.argv[1]=='list':
 print(json.dumps([{'Name':p.name} for p in (root/'vms').glob('*')]))
elif sys.argv[1]=='get':
 if os.environ.get('TEST_FAIL_PROMOTION') and sys.argv[2]=='test-vm' and ((root/'vms'/'test-vm')/'disk.img').exists():sys.exit(1)
 running=bool(os.environ.get('TEST_RUNNING')) or bool(os.environ.get('TEST_PROMOTED_RUNNING') and sys.argv[2]=='test-vm' and ((root/'vms'/'test-vm')/'disk.img').exists())
 print(json.dumps({'CPU':6,'Memory':12288,'Disk':1,'Running':running,'State':'running' if running else 'stopped'}))
elif sys.argv[1]=='import':
 data=Path(sys.argv[2]).read_bytes()
 if os.environ.get('TEST_FAIL_IMPORT'):sys.exit(1)
 destination=root/'vms'/sys.argv[3];destination.mkdir(parents=True)
 (destination/'disk.img').write_bytes(data)
 (destination/'config.json').write_bytes(b'changed' if os.environ.get('TEST_CHANGE_CONFIG') else base64.b64decode(os.environ['TEST_CONFIG']))
'''


class StreamingRestore(unittest.TestCase):
    def exercise(self, failure=None, existing=False, follow=False, transient=None):
        with tempfile.TemporaryDirectory() as temporary:
            home = Path(temporary).resolve()
            tart = home / 'tart'
            tart.write_text(FAKE_TART)
            tart.chmod(0o700)
            path = home / 'Projects/aglit-mac/test-vm'
            link = home / '.tart/vms/test-vm'
            if existing:
                path.mkdir(parents=True)
                (path/'original.txt').write_bytes(b'original-user-data')
                (path/'config.json').write_bytes(b'original-hardware')
                link.parent.mkdir(parents=True)
                link.symlink_to(path)
            config_bytes = b'{"cpuCount":6,"memorySize":12884901888,"diskSize":1000000000,"macAddress":"02:00:00:00:00:01"}'
            source = b'captured-state' * 23
            prefix = 'test/archive.parts/12345678-1234-1234-1234-123456789abc'
            manifest = dict(format='aglit-vm-chunks-v1',artifactFormat='tartExport',objectKey='test/archive',vmName='test-vm',sourceHost='source-host',partPrefix=prefix,partCount=(len(source)+63)//64,chunkSize=64,size=len(source),sha256=hashlib.sha256(source).hexdigest(),sourceConfigSha256=hashlib.sha256(config_bytes).hexdigest(),sourceDiskBytes=1000000000,sourceSpecs=dict(CPU=6,Memory=12288,Disk=1))
            if failure == 'digest':manifest['sha256']='0'*64
            if failure == 'source':manifest['sourceHost']='different-host'
            if failure == 'specs':manifest['sourceSpecs']['CPU']=7
            if failure == 'collision':
                other=home/'.tart/vms/other-vm'
                other.mkdir(parents=True)
                (other/'config.json').write_bytes(config_bytes)
            objects = {prefix+'/'+str(index).zfill(6):source[index*64:(index+1)*64] for index in range(manifest['partCount'])}
            raw=json.dumps(manifest).encode()
            objects['test/archive.manifest.json']=raw
            objects[prefix+'/manifest.json']=b'{}' if failure == 'immutable' else raw
            if failure == 'chunk':objects[prefix+'/000000']=b'wrong-length'
            delivered = set()
            attempts = {}
            def request(method,key):
                if failure == 'concurrent' and key.endswith('/000000'):
                    path.mkdir(parents=True)
                    (path/'original.txt').write_bytes(b'other-owner-data')
                if follow:
                    self.assertFalse(path.exists() and not existing)
                    attempts[key]=attempts.get(key,0)+1
                    transient_key = prefix+'/manifest.json' if transient=='manifest' else prefix+'/000000'
                    if transient and key==transient_key and attempts[key] < 3:
                        if transient=='http':raise module.R2RequestError(503)
                        raise TimeoutError('simulated HTTPS handshake timeout')
                    if key.endswith('/manifest.json') and (len(delivered) < manifest['partCount'] or failure == 'incomplete'):
                        raise module.R2RequestError(404)
                    if key == 'test/archive.manifest.json' and failure == 'pointer': return b'{}'
                    if key not in objects: raise module.R2RequestError(404)
                    if key.rsplit('/',1)[-1].isdigit():delivered.add(key)
                return objects[key]
            env={'TEST_REAL_TART_HOME':str(home/'.tart'),'TEST_CONFIG':base64.b64encode(config_bytes).decode()}
            for key,label in [('TEST_RUNNING','running'),('TEST_FAIL_IMPORT','import'),('TEST_CHANGE_CONFIG','hardware'),('TEST_FAIL_PROMOTION','promotion'),('TEST_PROMOTED_RUNNING','live_promotion')]:
                if failure == label:env[key]='1'
            symlink = module.os.symlink
            with mock.patch.dict(os.environ,env), mock.patch.object(module.time,'sleep'), mock.patch.object(module.os,'symlink',side_effect=OSError('blocked') if failure == 'symlink' else symlink), mock.patch.object(module.shutil,'disk_usage',return_value=type('Usage',(),{'free':0 if failure == 'space' else 10*1024**3})()):
                options=dict(vmName='test-vm',objectKey='test/archive',sourceHost='source-host',restorePath='Projects/aglit-mac/test-vm',replace=True)
                extra = {}
                if follow:
                    options['followPartPrefix']=prefix
                    options['sourceSnapshot']=dict(sourceConfigSha256=hashlib.sha256(config_bytes).hexdigest(),sourceDiskBytes=1000000000,sourceSpecs=dict(CPU=6,Memory=12288,Disk=1))
                    if failure=='snapshot':options['sourceSnapshot']['sourceConfigSha256']='0'*64
                    extra=dict(follow_poll_seconds=.001,follow_timeout_seconds=.1 if failure=='incomplete' else 10)
                with mock.patch.object(module,'FOLLOW_CAPTURE_CHUNK_SIZE',64):
                    self.run_restore(failure,existing,options,request,tart,home,path,link,source,config_bytes,other if failure=='collision' else None,extra)
            self.assertFalse(list(path.parent.glob('.aglit-vm-restore-*')))
            self.assertFalse(list(path.parent.glob('*.tvm')))

    def run_restore(self,failure,existing,options,request,tart,home,path,link,source,config_bytes,other,extra):
        if failure:
            with self.assertRaises((RuntimeError,ValueError,OSError,subprocess.CalledProcessError)):
                module.restore(options,request,tart=str(tart),home=home,reserve_bytes=0,**extra)
            if failure in ('promotion','live_promotion','symlink'):
                self.assertEqual((path/'disk.img').read_bytes(),source)
                self.assertEqual((path/'config.json').read_bytes(),config_bytes)
                if failure == 'symlink':self.assertFalse(os.path.lexists(link))
            elif failure == 'concurrent':
                self.assertEqual((path/'original.txt').read_bytes(),b'other-owner-data')
            elif existing:
                self.assertEqual((path/'original.txt').read_bytes(),b'original-user-data')
                self.assertEqual((path/'config.json').read_bytes(),b'original-hardware')
                self.assertEqual(link.resolve(),path)
            else:
                self.assertFalse(os.path.lexists(link))
                self.assertFalse(path.exists())
            if failure == 'collision':self.assertEqual((other/'config.json').read_bytes(),config_bytes)
        else:
            module.restore(options,request,tart=str(tart),home=home,reserve_bytes=0,**extra)
            self.assertEqual((path/'disk.img').read_bytes(),source)
            self.assertEqual((path/'config.json').read_bytes(),config_bytes)
            self.assertEqual(link.resolve(),path)

    def test_verified_stream_promotes_stopped_vm_without_full_temporary_archive(self):self.exercise()
    def test_wrong_complete_digest_never_promotes(self):self.exercise('digest')
    def test_import_failure_never_promotes(self):self.exercise('import')
    def test_config_identity_change_never_promotes(self):self.exercise('hardware')
    def test_specification_change_never_promotes(self):self.exercise('specs')
    def test_running_target_not_stopped_by_restore(self):self.exercise('running',existing=True)
    def test_registration_failure_preserves_verified_image(self):self.exercise('symlink')
    def test_unknown_promoted_state_preserves_verified_image(self):self.exercise('promotion')
    def test_running_promoted_vm_is_never_removed(self):self.exercise('live_promotion')
    def test_short_chunk_never_promotes(self):self.exercise('chunk')
    def test_immutable_manifest_difference_refused(self):self.exercise('immutable')
    def test_source_image_mismatch_refused(self):self.exercise('source')
    def test_insufficient_space_refused_before_import(self):self.exercise('space')
    def test_existing_target_preserved_even_with_replace(self):self.exercise('replace',existing=True)
    def test_concurrently_created_target_preserved(self):self.exercise('concurrent')
    def test_duplicate_mac_address_does_not_change_hardware_identity(self):self.exercise('collision')
    def test_follow_receives_chunks_before_manifest_and_promotes_only_complete_capture(self):self.exercise(follow=True)
    def test_follow_wrong_final_digest_never_promotes(self):self.exercise('digest',follow=True)
    def test_follow_wrong_final_source_never_promotes(self):self.exercise('source',follow=True)
    def test_follow_changed_final_specs_never_promotes(self):self.exercise('specs',follow=True)
    def test_follow_incomplete_capture_times_out_and_cleans_private_import(self):self.exercise('incomplete',follow=True)
    def test_follow_wrong_image_pointer_never_promotes(self):self.exercise('pointer',follow=True)
    def test_follow_changed_source_snapshot_never_promotes(self):self.exercise('snapshot',follow=True)
    def test_follow_transient_chunk_transport_failure_retries_without_losing_data(self):self.exercise(follow=True,transient='chunk')
    def test_follow_transient_manifest_transport_failure_retries(self):self.exercise(follow=True,transient='manifest')
    def test_follow_transient_http_failure_retries(self):self.exercise(follow=True,transient='http')
    def test_follow_existing_target_preserved(self):self.exercise('replace',existing=True,follow=True)
    def test_cli_requires_explicit_target_only_r2_restore(self):
        cli=str(Path(__file__).with_name('vm-images.mjs'))
        for args in [[],['--via-r2'],['--target-only']]:
            result=subprocess.run(['node',cli,'restore','--device','mac','--stream-import',*args],capture_output=True,text=True,timeout=10)
            self.assertNotEqual(result.returncode,0)
            self.assertIn('requires --via-r2 and --target-only',result.stderr)
        for args in [[],['--stream-import','--via-r2','--target-only'],['--stream-import','--via-r2','--target-only','--bootstrap']]:
            result=subprocess.run(['node',cli,'restore','--device','mac','--follow-part-prefix','different/image.parts/12345678-1234-1234-1234-123456789abc',*args],capture_output=True,text=True,timeout=10)
            self.assertNotEqual(result.returncode,0)
            self.assertIn('--follow-part-prefix',result.stderr)


if __name__ == '__main__':unittest.main()
