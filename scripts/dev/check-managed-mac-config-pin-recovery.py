#!/usr/bin/env python3
"""Exercise the actual recovery path/CAS with explicit local native adapters.

No employee connection, sudo execution or production record mutation. Native
owner/VM observations are adapters; real files, hashes, plutil, RSA public-key
parsing, archive/exclusive/replacement behavior run locally.
"""
import contextlib, copy, hashlib, importlib.util, io, json, os, pathlib, socket, stat, tempfile, time, unittest.mock, uuid

ROOT = pathlib.Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('enrollment', ROOT/'packages/host-app/scripts/managed-mac-enrollment-native.py')
w = importlib.util.module_from_spec(spec); spec.loader.exec_module(w)
HELPER = (ROOT/'scripts/deploy/customer-qualification-maintenance-mac.py').read_text()
registry = json.loads((ROOT/'packages/pipeline-app/data/managed-device-registry.json').read_text())
PUBLIC = next(d['deviceIdentity']['publicKey'] for d in registry if d.get('platform')=='mac' and d.get('deviceIdentity',{}).get('publicKey'))
SHA = lambda data: hashlib.sha256(data).hexdigest()
UID = os.getuid()
passed=[]

def rejects(name, action):
    try: action()
    except Exception: passed.append(name)
    else: raise AssertionError('Expected refusal: '+name)

with tempfile.TemporaryDirectory(prefix='aglit-enrollment-pin-recovery-') as temporary, tempfile.TemporaryDirectory(prefix='aglit-host-update-',dir='/private/tmp') as socket_directory, socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as owner_socket:
    root=pathlib.Path(temporary).resolve();vm=root/'vm';vm.mkdir();(vm/'disk.img').write_bytes(b'local native disk adapter')
    config=vm/'config.json';config.write_text('{"cpuCount":4,"memorySize":8589934592}\n')
    canonical=w.run(['/usr/bin/plutil','-convert','xml1','-o','-','-'],config.read_bytes(),262144)
    public_der=w.run(['/usr/bin/openssl','pkey','-pubin','-outform','DER'],PUBLIC.encode(),8192)
    target=root/'host-vm-enrollment.json';profile=root/'profile';profile.mkdir();app=root/'Aglit AI.app';app.mkdir()
    process={'pid':987654321,'birthDigest':'b'*64,'executableSha256':'c'*64}
    old={'kind':'aglit-managed-mac-host-enrollment-v1','uid':UID,'physicalHostUuid':'12345678-1234-1234-1234-123456789ABC',
         'vmDirectory':str(vm),'vmConfigSha256':'a'*64,'deviceId':'0123456789abcdef','devicePublicKey':PUBLIC,
         'options':{'vmId':'test-vm','sshUser':'test','sshIdentityFile':'/fixture/id','sshKnownHostsFile':'/fixture/known','guestApiPort':49117}}
    oldraw=(json.dumps(old,indent=2)+'\n').encode();target.write_bytes(oldraw)
    record={**old,'vmConfigSha256':SHA(config.read_bytes()),'vmConfigCanonicalSha256':SHA(canonical)}
    value={'kind':'aglit-managed-mac-config-pin-recovery-v1','requestId':str(uuid.uuid4()),'expiresAt':int(time.time())+600,
           'deviceId':old['deviceId'],'deviceFingerprint':SHA(public_der),'hostDns':'fixture.tailnet.ts.net',
           'physicalHostUuid':old['physicalHostUuid'],'uid':UID,'vmDirectory':str(vm),'vmName':'test-vm',
           'originalEnrollmentSha256':SHA(oldraw),'currentRawConfigSha256':record['vmConfigSha256'],
           'currentCanonicalConfigSha256':record['vmConfigCanonicalSha256'],'installedSourceCommit':'d'*40,'hostProcess':process}
    req={'deviceId':old['deviceId'],'devicePublicKey':PUBLIC,'hostDns':value['hostDns'],'vmName':'test-vm','recoverConfigPin':value,'install':True}
    endpoint=str(pathlib.Path(socket_directory)/'owner.sock');owner_socket.bind(endpoint);os.chmod(endpoint,0o600)
    owner={'kind':'aglit-host-update-owner-v1','endpoint':endpoint,'capability':'e'*64,'pid':process['pid'],'owner':{'uid':UID},'installedSource':value['installedSourceCommit'],'executable':str(app/'Contents/MacOS/Aglit AI'),'instanceId':str(uuid.uuid4())}
    owner_file=profile/'managed-update-owner.json';owner_file.write_text(json.dumps(owner));owner_file.chmod(0o600)
    marker=root/'quiesced';expected_processes={'tart':{'pid':123},'virtualization':{'process':{'pid':124}}}
    # Keep existing file custody checks while mapping the fixture's administrator
    # UID to this local test owner. Native-only observations are explicit adapters.
    adapter='''
_native_identity=identity
identity=lambda path,uid,directory=False,private=True:_native_identity(path,ACTUAL_UID if uid==0 else uid,directory,private)
parents=lambda path:None
paths_for=lambda value:{'home':FIXTURE_ROOT,'profile':FIXTURE_PROFILE,'app':FIXTURE_APP}
native_host=lambda:FIXTURE_HOST
app_admission=lambda *args:{'executable':str(FIXTURE_APP/'Contents/MacOS/Aglit AI'),'executableSha256':FIXTURE_PROCESS['executableSha256']}
occurrence=lambda pid,uid:(FIXTURE_PROCESS,str(FIXTURE_APP/'Contents/MacOS/Aglit AI'))
def original_vm_processes(value,vm,expected=None):
 need(expected is None or expected==FIXTURE_PROCESSES)
 return FIXTURE_PROCESSES
def assert_consumers_closed(*args):
 need(not FIXTURE_BUSY)
def quiesce(*args):
 need(not FIXTURE_BUSY)
 FIXTURE_MARKER.write_text('authenticated owner ACK adapter')
 return FIXTURE_PROCESS
'''
    prefix='\n'.join([
      'ACTUAL_UID='+repr(UID),'FIXTURE_ROOT=pathlib.Path('+repr(str(root))+')',
      'FIXTURE_PROFILE=pathlib.Path('+repr(str(profile))+')','FIXTURE_APP=pathlib.Path('+repr(str(app))+')',
      'FIXTURE_MARKER=pathlib.Path('+repr(str(marker))+')','FIXTURE_HOST='+repr(old['physicalHostUuid']),
      'FIXTURE_PROCESS='+repr(process),'FIXTURE_PROCESSES='+repr(expected_processes),'FIXTURE_BUSY=False'])
    fixture_helper=HELPER+'\n'+prefix+'\n'+adapter
    # Native alias must still resolve to the exact fixture VM.
    (root/'.tart/vms').mkdir(parents=True);(root/'.tart/vms/test-vm').symlink_to(vm)
    fixture_helper+='\nENROLLMENT=pathlib.Path('+repr(str(target))+')\n'
    w.CUSTODY_SOURCE=fixture_helper
    w.recovery_root_python=lambda:'/fixture/proven-root-python'
    real_canonical=w.canonical
    w.canonical=lambda file,uid,private=False,directory=False:real_canonical(file,UID if uid==0 else uid,private,directory)
    original_run=w.run
    calls=[]
    def native_run(argv,data=None,limit=65536):
        if argv==['/usr/sbin/ioreg','-r','-c','IOHIDSystem']:return b'"HIDIdleTime" = 61000000000'
        if argv[0]=='/usr/bin/sudo':
            payload=json.loads(data);calls.append(payload['action'])
            saved_stdin=__import__('sys').stdin
            try:
                __import__('sys').stdin=io.TextIOWrapper(io.BytesIO(data))
                # The actual privileged program executes with fixture native
                # observations, on real local files; never invoke real sudo.
                with unittest.mock.patch.object(os,'getuid',return_value=0),contextlib.redirect_stdout(io.StringIO()):
                    exec(argv[-1],{'__name__':'recovery_fixture'})
            finally: __import__('sys').stdin=saved_stdin
            return b'{}'
        return original_run(argv,data,limit)
    w.run=native_run
    before_calls=list(calls)
    def unavailable_interpreter():raise FileNotFoundError('Fixture root-safe interpreter unavailable')
    w.recovery_root_python=unavailable_interpreter;w.run=native_run
    rejects('missing root-safe interpreter => no sudo or owner contact',lambda:w.recover_config_pin(req,record,target,root))
    assert calls==before_calls and not marker.exists() and target.read_bytes()==oldraw
    w.recovery_root_python=lambda:'/fixture/proven-root-python'
    # Denied exact admin program must prevent the owner contact and all writes.
    def no_admin(argv,data=None,limit=65536):
        if argv[0]=='/usr/bin/sudo':raise PermissionError('Fixture administrator unavailable')
        return original_run(argv,data,limit)
    w.run=no_admin
    rejects('no admin => no quiesce or writes',lambda:w.recover_config_pin(req,record,target,root))
    assert w.phase=='recovery-admin' and not marker.exists() and target.read_bytes()==oldraw and len(list(root.glob('*recovery*')))==0
    w.run=native_run
    readonly={**req,'install':False};before_calls=list(calls)
    assert w.recover_config_pin(readonly,record,target,root)=={**old,'vmConfigCanonicalSha256':record['vmConfigCanonicalSha256']}
    assert calls==before_calls and not marker.exists() and target.read_bytes()==oldraw
    passed.append('read-only preparation does not authorize root or quiesce')
    owner_file.write_text(json.dumps({**owner,'installedSource':'f'*40}))
    rejects('changed owner descriptor',lambda:w.recover_config_pin(req,record,target,root))
    assert not marker.exists() and target.read_bytes()==oldraw
    owner_file.write_text(json.dumps(owner))
    matching_raw={**old,'vmConfigSha256':record['vmConfigSha256']};matching_bytes=json.dumps(matching_raw).encode()
    matching_value={**value,'originalEnrollmentSha256':SHA(matching_bytes)}
    rejects('matching raw must use normal upgrade',lambda:w.recovery_request(matching_value,req,record,matching_bytes))
    already_canonical={**old,'vmConfigCanonicalSha256':record['vmConfigCanonicalSha256']};canonical_bytes=json.dumps(already_canonical).encode()
    canonical_value={**value,'originalEnrollmentSha256':SHA(canonical_bytes)}
    rejects('existing canonical pin cannot be replaced',lambda:w.recovery_request(canonical_value,req,record,canonical_bytes))
    expired=copy.deepcopy(value);expired['expiresAt']=int(time.time())-1
    rejects('expired before native contact',lambda:w.recovery_structure(expired))
    unknown=copy.deepcopy(value);unknown['extra']=True
    rejects('unknown before native contact',lambda:w.recovery_structure(unknown))
    swapped=copy.deepcopy(req);swapped['recoverConfigPin']['physicalHostUuid']='87654321-1234-1234-1234-123456789ABC'
    rejects('physical host swap',lambda:w.recover_config_pin(swapped,record,target,root))
    identity_change=copy.deepcopy(record);identity_change['options']['guestApiPort']=12345
    rejects('identity/options changed',lambda:w.recover_config_pin(req,identity_change,target,root))
    w.CUSTODY_SOURCE=fixture_helper+'\nFIXTURE_BUSY=True\n'
    rejects('busy owner => no pin write',lambda:w.recover_config_pin(req,record,target,root))
    assert not marker.exists() and target.read_bytes()==oldraw
    w.CUSTODY_SOURCE=fixture_helper
    def active_user(argv,data=None,limit=65536):
        if argv==['/usr/sbin/ioreg','-r','-c','IOHIDSystem']:return b'"HIDIdleTime" = 1000000000'
        return native_run(argv,data,limit)
    w.run=active_user
    rejects('active native user => no owner contact',lambda:w.recover_config_pin(req,record,target,root))
    assert not marker.exists() and target.read_bytes()==oldraw
    w.run=native_run
    # A concurrent root-record write after authenticated ACK must survive CAS.
    def race_run(argv,data=None,limit=65536):
        if argv[0]=='/usr/bin/sudo' and json.loads(data)['action']=='commit':target.write_bytes(oldraw+b' ')
        return native_run(argv,data,limit)
    w.run=race_run
    rejects('concurrent root record preserved',lambda:w.recover_config_pin(req,record,target,root))
    assert marker.exists() and target.read_bytes()==oldraw+b' '
    target.write_bytes(oldraw);marker.unlink();w.run=native_run
    real_write=os.write
    with unittest.mock.patch.object(os,'write',side_effect=lambda fd,data:real_write(fd,data[:-1] if stat.S_ISREG(os.fstat(fd).st_mode) else data)):
        rejects('short archive write => original pin preserved',lambda:w.recover_config_pin(req,record,target,root))
    partial_archive=target.with_name('host-vm-enrollment.config-pin-recovery-'+value['requestId']+'.json')
    assert target.read_bytes()==oldraw and partial_archive.read_bytes()==oldraw[:-1]
    partial_archive.unlink();marker.unlink()  # Only owned temporary fixture artifacts.
    replacement=w.recover_config_pin(req,record,target,root)
    assert replacement=={**old,'vmConfigCanonicalSha256':record['vmConfigCanonicalSha256']}
    assert json.loads(target.read_bytes())==replacement and marker.exists()
    archive=target.with_name('host-vm-enrollment.config-pin-recovery-'+value['requestId']+'.json')
    assert archive.read_bytes()==oldraw and archive.stat().st_mode&0o777==0o600
    assert replacement['vmConfigSha256']==old['vmConfigSha256'] and replacement['options']==old['options']
    passed.append('real CAS adds canonical only, archives exact old bytes')
    rejects('replay after commit',lambda:w.recover_config_pin(req,record,target,root))
    # Same nonce cannot overwrite the archive even if old state reappears.
    target.write_bytes(oldraw)
    rejects('archive nonce replay',lambda:w.recover_config_pin(req,record,target,root))
    assert archive.read_bytes()==oldraw and target.read_bytes()==oldraw
    print(json.dumps({'passed':passed,'count':len(passed),'nativeObservations':'explicit local adapters; actual physical proof remains separate'},indent=2))
