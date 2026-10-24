#!/usr/bin/env python3
"""Private source-only administrative enrollment worker; stdin carries public registry metadata."""
import base64, hashlib, json, os, pathlib, re, secrets, shlex, stat, subprocess, sys, tempfile, time

PHASES = ('input', 'native-host', 'host-assignment', 'hardware', 'vm-config',
          'tart-publisher', 'vm-state', 'ssh-custody', 'guest-identity-proof',
          'guest-runtime-port', 'enrollment-record', 'install-parents', 'install-record',
          'recovery-request', 'recovery-native', 'recovery-admin', 'recovery-quiesce', 'recovery-commit')
phase = 'input'

def step(value):
    global phase
    if value not in PHASES: raise RuntimeError('Closed native enrollment phase required')
    phase = value

def run(args, data=None, limit=65536):
    result = subprocess.run(args, input=data, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=20)
    if result.returncode or len(result.stdout) > limit:
        raise RuntimeError('Native managed enrollment check failed')
    return result.stdout

def canonical(file, uid, private=False, directory=False):
    p = pathlib.Path(file)
    s = p.lstat()
    if p.resolve() != p or s.st_uid != uid or stat.S_ISLNK(s.st_mode) or s.st_mode & (0o077 if private else 0o022):
        raise RuntimeError('Original native custody required')
    if directory:
        if not stat.S_ISDIR(s.st_mode): raise RuntimeError('Native directory required')
    elif not stat.S_ISREG(s.st_mode) or s.st_nlink != 1:
        raise RuntimeError('Native regular file required')
    return s

def closed_json(raw):
    def pairs(items):
        value = {}
        for key, item in items:
            if key in value: raise RuntimeError('Duplicate request key')
            value[key] = item
        return value
    return json.loads(raw, object_pairs_hook=pairs)

def recovery_structure(value):
    keys = {'kind','requestId','expiresAt','deviceId','deviceFingerprint','hostDns','physicalHostUuid',
            'uid','vmDirectory','vmName','originalEnrollmentSha256','currentRawConfigSha256',
            'currentCanonicalConfigSha256','installedSourceCommit','hostProcess'}
    if not isinstance(value, dict) or set(value) != keys: raise RuntimeError('Closed recovery request required')
    if (value['kind'] != 'aglit-managed-mac-config-pin-recovery-v1'
            or not isinstance(value['requestId'], str) or not re.fullmatch(r'[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}',value['requestId'])
            or type(value['expiresAt']) is not int or not time.time() < value['expiresAt'] <= time.time()+1800
            or type(value['uid']) is not int or value['uid'] < 501
            or not re.fullmatch(r'[a-f0-9]{40}',value['installedSourceCommit'])):
        raise RuntimeError('Fresh bounded administrative request required')
    for key in ['deviceFingerprint','originalEnrollmentSha256','currentRawConfigSha256','currentCanonicalConfigSha256']:
        if not isinstance(value[key],str) or not re.fullmatch(r'[a-f0-9]{64}',value[key]): raise RuntimeError('Exact recovery pin required')
    process = value['hostProcess']
    if (not isinstance(process,dict) or set(process) != {'pid','birthDigest','executableSha256'}
            or type(process['pid']) is not int or process['pid'] <= 1
            or any(not isinstance(process[k],str) or not re.fullmatch(r'[a-f0-9]{64}',process[k]) for k in ['birthDigest','executableSha256'])):
        raise RuntimeError('Exact original native Host occurrence required')
    if (not isinstance(value['hostDns'],str) or not re.fullmatch(r'[a-z0-9-]+\.tailnet\.ts\.net',value['hostDns'])
            or not isinstance(value['deviceId'],str) or not re.fullmatch(r'[a-f0-9]{16}',value['deviceId'])
            or not isinstance(value['vmName'],str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,63}',value['vmName'])
            or not isinstance(value['physicalHostUuid'],str) or not re.fullmatch(r'[A-Fa-f0-9]{8}-(?:[A-Fa-f0-9]{4}-){3}[A-Fa-f0-9]{12}',value['physicalHostUuid'])
            or not isinstance(value['vmDirectory'],str) or not re.fullmatch(r'/[^\x00-\x1f\x7f]+',value['vmDirectory']) or len(value['vmDirectory'])>4096):
        raise RuntimeError('Closed original host selectors required')

def recovery_request(value, request, record, previous_bytes):
    recovery_structure(value)
    sha = lambda raw: hashlib.sha256(raw).hexdigest()
    pub = run(['/usr/bin/openssl','pkey','-pubin','-outform','DER'],request['devicePublicKey'].encode(),8192)
    if (value['deviceId'] != request['deviceId'] or value['deviceFingerprint'] != sha(pub)
            or value['hostDns'] != request['hostDns'] or value['vmName'] != request['vmName']
            or any(value[k] != record[k] for k in ['uid','physicalHostUuid','vmDirectory'])
            or value['currentRawConfigSha256'] != record['vmConfigSha256']
            or value['currentCanonicalConfigSha256'] != record['vmConfigCanonicalSha256']
            or value['originalEnrollmentSha256'] != sha(previous_bytes)):
        raise RuntimeError('Original physical identity or current config differs')
    previous = closed_json(previous_bytes)
    legacy = {k:v for k,v in record.items() if k not in ['vmConfigSha256','vmConfigCanonicalSha256']}
    if (not isinstance(previous,dict) or 'vmConfigCanonicalSha256' in previous
            or {k:v for k,v in previous.items() if k != 'vmConfigSha256'} != legacy
            or not isinstance(previous.get('vmConfigSha256'),str) or not re.fullmatch(r'[a-f0-9]{64}',previous['vmConfigSha256'])
            or previous['vmConfigSha256'] == record['vmConfigSha256']):
        raise RuntimeError('Exact differing legacy record required; use normal additive upgrade when raw matches')
    return {**previous,'vmConfigCanonicalSha256':record['vmConfigCanonicalSha256']}

def recovery_root_python():
    # Never invoke /usr/bin/python3: on an unprovisioned Mac it is an installer
    # launcher. Never elevate a user-writable Homebrew interpreter either.
    framework=pathlib.Path('/Library/Developer/CommandLineTools/Library/Frameworks/Python3.framework')
    executable=(pathlib.Path('/Library/Developer/CommandLineTools/usr/bin/python3')).resolve(strict=True)
    if framework.resolve()!=framework or framework not in executable.parents:
        raise RuntimeError('Existing root-safe native Python required')
    for parent in [framework,*framework.parents]: canonical(parent,0,directory=True)
    count=0
    for directory,dirs,files in os.walk(framework,followlinks=False):
        for name in [*dirs,*files]:
            count+=1
            if count>20000: raise RuntimeError('Bounded protected interpreter required')
            file=pathlib.Path(directory)/name;s=file.lstat()
            if s.st_uid!=0 or (not stat.S_ISLNK(s.st_mode) and s.st_mode&0o022):
                raise RuntimeError('Root-owned interpreter resources required')
            if stat.S_ISLNK(s.st_mode) and framework not in file.resolve(strict=True).parents:
                raise RuntimeError('Protected interpreter resource escaped')
    canonical(executable,0)
    run(['/usr/bin/codesign','--verify','--deep','--strict','-R','=anchor apple',str(framework)])
    probe=run([str(executable),'-I','-S','-c','import sys;print(sys.executable);print(sys.version_info.major);print(sys.version_info.minor)'],limit=4096).decode().splitlines()
    if len(probe)!=3 or probe[0]!=str(executable) or probe[1]!='3' or not probe[2].isdigit() or int(probe[2])<9:
        raise RuntimeError('Existing native interpreter probe differs')
    return str(executable)

# Same fixed reviewed native custody code as qualification maintenance. This is
# embedded by the source-only preparer, never accepted in operator JSON.
RECOVERY_COMMIT = r'''
import fcntl,hashlib,json,os,pathlib,stat,sys,tempfile,time
c={'__name__':'aglit_native_custody'};exec(CUSTODY_SOURCE,c)
payload=c['load'](sys.stdin.buffer.read(65537));c['closed'](payload,['action','request','vmProcesses'])
v=payload['request'];p=c['ENROLLMENT'];c['need'](os.getuid()==0 and payload['action'] in ['preflight','commit'])
value={'owner':{'uid':v['uid']},'original':{'vmId':v['vmName'],'installedSourceCommit':v['installedSourceCommit']}}
paths=c['paths_for']({**value,'scopeId':v['requestId']})
c['parents'](p);oldraw=c['file_bytes'](p);old=c['load'](oldraw)
c['need'](c['sha'](oldraw)==v['originalEnrollmentSha256'] and 'vmConfigCanonicalSha256' not in old
 and old['uid']==v['uid'] and old['physicalHostUuid']==v['physicalHostUuid']==c['native_host']()
 and old['deviceId']==v['deviceId'] and old['options']['vmId']==v['vmName'] and old['vmDirectory']==v['vmDirectory'])
der=c['run'](['/usr/bin/openssl','pkey','-pubin','-outform','DER'],old['devicePublicKey'].encode(),8192)
c['need'](c['sha'](der)==v['deviceFingerprint'])
directory=pathlib.Path(v['vmDirectory']);c['identity'](directory,v['uid'],directory=True,private=False)
alias=paths['home']/'.tart/vms'/v['vmName'];c['need'](alias.resolve()==directory and os.lstat(alias).st_uid==v['uid'])
config=directory/'config.json';raw=c['file_bytes'](config,v['uid'],65536,False)
canonical=c['run'](['/usr/bin/plutil','-convert','xml1','-o','-','-'],raw,262144)
c['need'](c['sha'](raw)==v['currentRawConfigSha256'] and c['sha'](canonical)==v['currentCanonicalConfigSha256'])
vm={'vmDirectory':str(directory),'vmDisk':c['identity'](directory/'disk.img',v['uid'],private=False)}
c['original_vm_processes'](value,vm,payload['vmProcesses'])
app=c['app_admission'](paths['app'],v['installedSourceCommit'])
if payload['action']=='preflight':
 c['need'](c['occurrence'](v['hostProcess']['pid'],v['uid'])[0]==v['hostProcess'])
else:
 try:os.kill(v['hostProcess']['pid'],0)
 except ProcessLookupError:pass
 else:raise RuntimeError('Original native owner remains')
 c['assert_consumers_closed']([paths['app'],paths['profile']],v['uid'],payload['vmProcesses']['tart'],payload['vmProcesses']['virtualization'])
c['need'](app['executableSha256']==v['hostProcess']['executableSha256'] and time.time()<v['expiresAt']<=time.time()+1800)
archive=p.with_name('host-vm-enrollment.config-pin-recovery-'+v['requestId']+'.json')
c['need'](not os.path.lexists(archive))
if payload['action']=='commit':
 lock=os.open(p.with_name('.config-pin-recovery.lock'),os.O_WRONLY|os.O_CREAT|os.O_NOFOLLOW,0o600)
 try:
  ls=os.fstat(lock);lock_id=c['identity'](p.with_name('.config-pin-recovery.lock'),0,private=True)
  c['need'](stat.S_ISREG(ls.st_mode) and ls.st_nlink==1 and stat.S_IMODE(ls.st_mode)==0o600 and (ls.st_dev,ls.st_ino)==(lock_id['dev'],lock_id['ino']))
  fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
  before=os.lstat(p);c['need'](c['file_bytes'](p)==oldraw and c['file_bytes'](config,v['uid'],65536,False)==raw)
  c['original_vm_processes'](value,vm,payload['vmProcesses'])
  c['assert_consumers_closed']([paths['app'],paths['profile']],v['uid'],payload['vmProcesses']['tart'],payload['vmProcesses']['virtualization'])
  fd=os.open(archive,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
  try:c['need'](os.write(fd,oldraw)==len(oldraw));os.fsync(fd)
  finally:os.close(fd)
  c['sync_directory'](p.parent)
  c['need'](c['file_bytes'](archive,private=True)==oldraw)
  new={**old,'vmConfigCanonicalSha256':v['currentCanonicalConfigSha256']}
  fd,name=tempfile.mkstemp(prefix='.config-pin-recovery-',dir=p.parent)
  try:
   encoded=c['encode'](new);os.fchmod(fd,stat.S_IMODE(before.st_mode));c['need'](os.write(fd,encoded)==len(encoded));os.fsync(fd);os.close(fd);fd=None
   after=os.lstat(p);stamp=lambda s:(s.st_dev,s.st_ino,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
   c['need'](stamp(before)==stamp(after) and c['file_bytes'](p)==oldraw and c['file_bytes'](config,v['uid'],65536,False)==raw)
   c['need'](time.time()<v['expiresAt']);os.replace(name,p);c['sync_directory'](p.parent)
   c['need'](c['load'](c['file_bytes'](p))==new and c['file_bytes'](archive,private=True)==oldraw)
  finally:
   if fd is not None:os.close(fd)
   if os.path.exists(name):os.unlink(name)
 finally:os.close(lock)
sys.stdout.write('{}')
'''

def recover_config_pin(request, record, target, home):
    step('recovery-request')
    canonical(target,0)
    previous_bytes = target.read_bytes()
    if len(previous_bytes)>32768: raise RuntimeError('Bounded root enrollment required')
    value=request['recoverConfigPin']
    replacement=recovery_request(value,request,record,previous_bytes)
    step('recovery-native')
    c={'__name__':'aglit_native_custody'};exec(CUSTODY_SOURCE,c)
    paths=c['paths_for']({'owner':{'uid':record['uid']},'scopeId':value['requestId']})
    native_value={'owner':{'uid':record['uid']},'original':{'vmId':request['vmName'],'installedSourceCommit':value['installedSourceCommit']}}
    app=c['app_admission'](paths['app'],value['installedSourceCommit'])
    if c['occurrence'](value['hostProcess']['pid'],record['uid'])[0] != value['hostProcess'] or app['executableSha256'] != value['hostProcess']['executableSha256']:
        raise RuntimeError('Original native Host differs')
    # Read-only counterpart of the existing canonical handshake. Its capability
    # stays in memory; quiesce rereads this protected owner before contacting it.
    owner_raw=c['file_bytes'](paths['profile']/'managed-update-owner.json',record['uid'],4096,True)
    owner=c['load'](owner_raw)
    c['closed'](owner,['kind','endpoint','capability','pid','owner','installedSource','executable','instanceId'])
    c['need'](owner['kind']=='aglit-host-update-owner-v1' and owner['owner']=={'uid':record['uid']}
              and owner['pid']==value['hostProcess']['pid'] and owner['installedSource']==value['installedSourceCommit']
              and owner['executable']==app['executable'] and c['HEX'].fullmatch(owner['capability']) and c['UUID'].fullmatch(owner['instanceId']))
    c['need'](isinstance(owner['endpoint'],str) and re.fullmatch(r'/private/tmp/aglit-host-update-[A-Za-z0-9_-]{6,64}/owner\.sock',owner['endpoint']))
    c['identity'](pathlib.Path(owner['endpoint']).parent,record['uid'],directory=True)
    socket_stat=os.lstat(owner['endpoint'])
    c['need'](stat.S_ISSOCK(socket_stat.st_mode) and socket_stat.st_uid==record['uid'] and stat.S_IMODE(socket_stat.st_mode)==0o600)
    c['need'](not os.path.lexists(target.with_name('host-vm-enrollment.config-pin-recovery-'+value['requestId']+'.json')))
    for leaf in ['host-generation-current.json','host-generation-pending.json']:
        c['need'](not os.path.lexists(paths['profile']/leaf))
    vm={'vmDirectory':record['vmDirectory'],'vmDisk':c['identity'](pathlib.Path(record['vmDirectory'])/'disk.img',record['uid'],private=False)}
    processes=c['original_vm_processes'](native_value,vm)
    if request['install']:
        step('recovery-admin')
        interpreter=recovery_root_python()
        command=['/usr/bin/sudo','-n',interpreter,'-I','-S','-c','CUSTODY_SOURCE = '+repr(CUSTODY_SOURCE)+'\n'+RECOVERY_COMMIT]
        payload={'action':'preflight','request':value,'vmProcesses':processes}
        # Execute the exact fixed privileged program in read-only preflight mode
        # before contacting the owner. No administrator access means no quit.
        run(command,json.dumps(payload).encode(),256)
        step('recovery-quiesce')
        idle=re.findall(r'"HIDIdleTime"\s*=\s*(\d+)',run(['/usr/sbin/ioreg','-r','-c','IOHIDSystem']).decode())
        c['need'](len(idle)==1 and int(idle[0])>=60_000_000_000)
        quiesced=c['quiesce'](native_value,paths,app)
        if quiesced != value['hostProcess']: raise RuntimeError('Quiesced owner differs')
        c['original_vm_processes'](native_value,vm,processes)
        step('recovery-commit');payload['action']='commit'
        run(command,json.dumps(payload).encode(),256)
        canonical(target,0)
        if closed_json(target.read_bytes()) != replacement: raise RuntimeError('Recovered enrollment differs')
    return replacement

def main():
    raw = sys.stdin.buffer.read(32769)
    if len(raw) > 32768: raise RuntimeError('Bounded request required')
    request = closed_json(raw)
    if sorted(k for k in request if k not in ['upgradeConfigPin','recoverConfigPin']) != ['deviceId','devicePublicKey','guestIdentityFile','guestKnownHostsFile','guestUser','hostDns','install','vmName'] or not isinstance(request.get('upgradeConfigPin', False), bool) or type(request['install']) is not bool or (request.get('upgradeConfigPin') and 'recoverConfigPin' in request):
        raise RuntimeError('Closed enrollment request required')
    if 'recoverConfigPin' in request: recovery_structure(request['recoverConfigPin'])
    step('native-host')
    uid = os.getuid()
    if uid == 0 or sys.platform != 'darwin' or run(['/usr/sbin/sysctl','-n','hw.optional.arm64']).strip() != b'1':
        raise RuntimeError('Original Apple Silicon host user required')
    if run(['/usr/sbin/sysctl','-n','hw.model']).strip().startswith(b'VirtualMac'):
        raise RuntimeError('Physical host enrollment required')
    name = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$')
    if not name.fullmatch(request['vmName']) or not name.fullmatch(request['guestUser']) or not re.fullmatch(r'[a-f0-9]{16}', request['deviceId']):
        raise RuntimeError('Registry managed VM assignment required')
    step('host-assignment')
    tailscale = next((x for x in ['/Applications/Tailscale.app/Contents/MacOS/Tailscale','/opt/homebrew/bin/tailscale','/usr/local/bin/tailscale'] if os.path.isfile(x)), None)
    if not tailscale: raise RuntimeError('Existing Tailscale host identity required')
    myself = json.loads(run([tailscale,'status','--json']))['Self']
    if myself['DNSName'].rstrip('.').lower() != request['hostDns'].rstrip('.').lower():
        raise RuntimeError('Registry original physical host assignment differs')
    step('hardware')
    hardware = run(['/usr/sbin/ioreg','-rd1','-c','IOPlatformExpertDevice']).decode()
    uuids = re.findall(r'"IOPlatformUUID"\s*=\s*"([A-Fa-f0-9-]{36})"', hardware)
    if len(uuids) != 1: raise RuntimeError('Physical host UUID unavailable')
    step('vm-config')
    home = pathlib.Path.home()
    vm_alias = home/'.tart/vms'/request['vmName']
    canonical(vm_alias.parent, uid, directory=True)
    alias_stat = vm_alias.lstat()
    if alias_stat.st_uid != uid or not (stat.S_ISDIR(alias_stat.st_mode) or stat.S_ISLNK(alias_stat.st_mode)):
        raise RuntimeError('Original owned Tart VM alias required')
    vm_directory = vm_alias.resolve(strict=True)
    canonical(vm_directory, uid, directory=True)
    config = vm_directory/'config.json'
    canonical(config, uid)
    config_bytes = config.read_bytes()
    if len(config_bytes) > 65536: raise RuntimeError('Bounded original VM config required')
    canonical_config = run(['/usr/bin/plutil','-convert','xml1','-o','-','-'],config_bytes,262144)
    config_canonical_digest = hashlib.sha256(canonical_config).hexdigest()
    step('tart-publisher')
    tart = None
    apps = [home/'Applications/tart.app', pathlib.Path('/Applications/tart.app'),
            home/'.local/opt/tart.app']
    # Homebrew's existing executable resolves into its installed versioned wrapper.
    # Admit that exact app with the same publisher requirement as direct installs;
    # never install Tart or choose an arbitrary Cellar version during enrollment.
    brew_executable = pathlib.Path('/opt/homebrew/bin/tart')
    if brew_executable.exists():
        executable = brew_executable.resolve(strict=True)
        cellar = pathlib.Path('/opt/homebrew/Cellar/tart')
        version = executable.parent.parent
        if (executable.name == 'tart' and executable.parent.name == 'bin'
                and version.parent == cellar
                and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._+-]{0,63}', version.name)):
            app = version/'libexec/tart.app'
            expected = '#!/bin/bash\nexec "'+str(app/'Contents/MacOS/tart')+'" "$@"\n'
            wrapper = executable.lstat()
            if (stat.S_ISREG(wrapper.st_mode) and wrapper.st_uid in (0, uid)
                    and not wrapper.st_mode & 0o022 and wrapper.st_size <= 512
                    and executable.read_text() == expected):
                apps.append(app)
    for app in apps:
        if not app.exists() or app.resolve() != app: continue
        try:
            run(['/usr/bin/codesign','--verify','--strict','--deep','-R','=identifier "com.github.cirruslabs.tart" and anchor apple generic and certificate leaf[subject.OU] = "9M2P8L4D89"', str(app)])
            tart = str(app/'Contents/MacOS/tart'); break
        except RuntimeError: pass
    if not tart: raise RuntimeError('Existing official signed Tart app required')
    step('vm-state')
    vm = json.loads(run([tart,'get',request['vmName'],'--format','json']))
    if vm.get('Running') is not True: raise RuntimeError('Original managed VM must already be running')
    address = run([tart,'ip',request['vmName']]).decode().strip()
    import ipaddress
    ip = ipaddress.IPv4Address(address)
    if not (address.startswith('10.') or address.startswith('192.168.')): raise RuntimeError('Private original guest address required')
    step('ssh-custody')
    for key in ['guestIdentityFile','guestKnownHostsFile']:
        if not os.path.isabs(request[key]): raise RuntimeError('Absolute existing SSH custody required')
        canonical(request[key], uid, True)
    alias = 'aglit-guest-' + request['vmName']
    # The existing known-hosts file must already pin this exact alias. This command
    # never scans/trusts a key or adds guest access to make enrollment pass.
    if not run(['/usr/bin/ssh-keygen','-F',alias,'-f',request['guestKnownHostsFile']]).strip():
        raise RuntimeError('Previously verified guest SSH alias required')
    ssh = ['/usr/bin/ssh','-F','/dev/null','-T','-o','GlobalKnownHostsFile=/dev/null','-o','IdentityAgent=none','-o','PasswordAuthentication=no','-o','KbdInteractiveAuthentication=no','-o','ForwardAgent=no','-o','BatchMode=yes','-o','ConnectTimeout=8','-o','StrictHostKeyChecking=yes','-o','UserKnownHostsFile='+request['guestKnownHostsFile'],'-o','IdentityFile='+request['guestIdentityFile'],'-o','IdentitiesOnly=yes','-o','HostKeyAlias='+alias,request['guestUser']+'@'+address]
    step('guest-identity-proof')
    challenge = ('aglit-managed-host-enrollment-v1\n'+request['deviceId']+'\n'+secrets.token_hex(32)).encode()
    signature = run(ssh+['/usr/bin/openssl dgst -sha256 -sign "$HOME/Library/Application Support/Aglit AI/app-rsa-key.pem"'],challenge,8192)
    # Only public identity material and the random signature enter temporary files.
    with tempfile.TemporaryDirectory(prefix='aglit-host-public-proof-') as directory:
        pub = pathlib.Path(directory)/'public.pem'; sig = pathlib.Path(directory)/'signature'
        pub.write_text(request['devicePublicKey']); sig.write_bytes(signature)
        run(['/usr/bin/openssl','dgst','-sha256','-verify',str(pub),'-signature',str(sig)],challenge,256)
    step('guest-runtime-port')
    sdk_probe = r'''
import json, os, pathlib, re, stat, subprocess, urllib.request
p = pathlib.Path.home()/'Library/Application Support/Aglit AI/ipc/sdk-ipc.json'
s = p.lstat()
def identity(value):
    return (value.st_dev,value.st_ino,value.st_mtime_ns,value.st_ctime_ns,value.st_size,value.st_mode,value.st_nlink,value.st_uid)
def private(value):
    return stat.S_ISREG(value.st_mode) and value.st_uid == os.getuid() and stat.S_IMODE(value.st_mode) == 0o600 and value.st_nlink == 1 and value.st_size <= 65536
if not private(s):
    raise RuntimeError('Private original SDK configuration required')
fd = os.open(p, os.O_RDONLY | os.O_NOFOLLOW)
opened = os.fstat(fd)
if not private(opened) or identity(opened) != identity(s):
    raise RuntimeError('Original SDK descriptor changed before read')
raw = os.read(fd, 65537)
if len(raw) > 65536:
    raise RuntimeError('Bounded original SDK descriptor required')
d = json.loads(raw)
if not isinstance(d, dict):
    raise RuntimeError('Original SDK configuration object required')
base = d.get('httpBaseUrl')
if 'httpBaseUrl' not in d:
    # Older native SDK descriptors omit the stable product API URL. Prove the
    # standard main port against its real authenticated supervisor and owner;
    # never enroll the separate diagnostic port or an immutable generation port.
    base = 'http://127.0.0.1:49117'
    request = urllib.request.Request(base+'/__aglit/deploy/status', headers={'x-aglit-sdk-authorization':d['token']})
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            raise RuntimeError('Supervisor redirect denied')
    with urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect()).open(request, timeout=8) as response:
        payload = response.read(65537)
        if len(payload) > 65536:
            raise RuntimeError('Bounded original supervisor status required')
        body = json.loads(payload)
    supervisor = body.get('supervisor') or {}
    active = supervisor.get('activeGenerationId')
    generation = (supervisor.get('generations') or {}).get(active) or {}
    health = generation.get('lastHealth') or {}
    owner = (supervisor.get('process') or {}).get('pid')
    pid = generation.get('pid')
    if (body.get('success') is not True or not isinstance(active, str) or not active
            or not isinstance(pid, int) or isinstance(pid, bool) or pid <= 0
            or not isinstance(owner, int) or isinstance(owner, bool) or owner <= 0
            or generation.get('status') != 'ready'
            or any(health.get(k) is not True for k in ['ok','mainOk','remoteOk'])
            or health.get('mainGenerationId') != active or health.get('remoteGenerationId') != active):
        raise RuntimeError('Healthy original supervisor required')
    os.kill(pid, 0)
    os.kill(owner, 0)
    listeners = subprocess.run(['/usr/sbin/lsof','-nP','-a','-iTCP:49117','-sTCP:LISTEN','-Fp'], capture_output=True, text=True, timeout=5)
    fields = listeners.stdout.splitlines()
    if (listeners.returncode or {f for f in fields if f.startswith('p')} != {'p'+str(owner)}
            or not any(re.fullmatch(r'f[0-9]+', f) for f in fields)
            or any(not re.fullmatch(r'[pf][0-9]+', f) for f in fields)):
        raise RuntimeError('Original stable main API owner required')
if not isinstance(base, str):
    raise RuntimeError('Existing SDK URL required')
after = p.lstat()
held = os.fstat(fd)
if not private(after) or not private(held) or identity(s) != identity(after) or identity(s) != identity(held):
    raise RuntimeError('Original SDK configuration changed')
os.close(fd)
print(base)
'''
    sdk_command = '/usr/bin/python3 -c ' + shlex.quote(sdk_probe)
    from urllib.parse import urlparse
    runtime = urlparse(run(ssh+[sdk_command],limit=256).decode().strip())
    if runtime.scheme != 'http' or runtime.hostname not in ['localhost','127.0.0.1'] or runtime.username or runtime.password or runtime.path not in ['', '/'] or runtime.query or runtime.fragment or not runtime.port or runtime.port == 49118:
        raise RuntimeError('Existing guest SDK stable loopback runtime required')
    step('enrollment-record')
    current_alias = vm_alias.lstat()
    if vm_alias.resolve(strict=True) != vm_directory or current_alias.st_uid != uid or current_alias.st_ino != alias_stat.st_ino or current_alias.st_dev != alias_stat.st_dev or config.read_bytes() != config_bytes:
        raise RuntimeError('Original VM changed during enrollment')
    record = {'kind':'aglit-managed-mac-host-enrollment-v1','uid':uid,'physicalHostUuid':uuids[0].upper(),'vmDirectory':str(vm_directory),'vmConfigSha256':hashlib.sha256(config_bytes).hexdigest(),'vmConfigCanonicalSha256':config_canonical_digest,'deviceId':request['deviceId'],'devicePublicKey':request['devicePublicKey'],'options':{'vmId':request['vmName'],'sshUser':request['guestUser'],'sshIdentityFile':request['guestIdentityFile'],'sshKnownHostsFile':request['guestKnownHostsFile'],'guestApiPort':runtime.port}}
    target = pathlib.Path('/Library/Application Support/Aglit AI/managed/host-vm-enrollment.json')
    if 'recoverConfigPin' in request:
        record = recover_config_pin(request,record,target,home)
        sys.stdout.write(json.dumps({'enrollment':record,'installed':request['install']},separators=(',',':')))
        return
    encoded = (json.dumps(record,sort_keys=True,indent=2)+'\n').encode()
    if request['install']:
        step('install-parents')
        # Preserve existing directory permissions. Create only missing fixed native
        # parents through the existing noninteractive administrator boundary.
        for parent in [pathlib.Path('/Library'),pathlib.Path('/Library/Application Support'),pathlib.Path('/Library/Application Support/Aglit AI'),target.parent]:
            if not parent.exists(): run(['/usr/bin/sudo','-n','/bin/mkdir','-m','755',str(parent)])
            canonical(parent,0,directory=True)
        step('install-record')
        if target.exists() or target.is_symlink():
            canonical(target,0)
            previous_bytes = target.read_bytes()
            previous = json.loads(previous_bytes)
            if previous != record:
                if previous.get('vmConfigCanonicalSha256') == config_canonical_digest and {k:v for k,v in previous.items() if k != 'vmConfigSha256'} == {k:v for k,v in record.items() if k != 'vmConfigSha256'}:
                    record = previous  # Already enrolled: preserve the original raw-byte pin.
                else:
                    # Only an explicit additive upgrade of the exact legacy record
                    # is admitted. Changed raw config/identity/options remain denied.
                    legacy = {k:v for k,v in record.items() if k != 'vmConfigCanonicalSha256'}
                    if not request.get('upgradeConfigPin', False) or previous != legacy:
                        raise RuntimeError('Differing enrollment preserved; explicit reviewed replacement required')
                    replacement = r"""
import hashlib,json,os,pathlib,stat,sys,tempfile
request=json.loads(sys.stdin.buffer.read(65537));p=pathlib.Path('/Library/Application Support/Aglit AI/managed/host-vm-enrollment.json')
expected=request['previousSha256'];new=request['record'];s=p.lstat()
assert os.getuid()==0 and stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o022 and p.resolve()==p
raw=p.read_bytes();old=json.loads(raw)
assert hashlib.sha256(raw).hexdigest()==expected and old=={k:v for k,v in new.items() if k!='vmConfigCanonicalSha256'}
config=pathlib.Path(old['vmDirectory'])/'config.json';cs=config.lstat()
assert config.resolve()==config and stat.S_ISREG(cs.st_mode) and cs.st_uid==old['uid'] and cs.st_nlink==1 and not cs.st_mode&0o022 and cs.st_size<=65536
current=config.read_bytes();assert hashlib.sha256(current).hexdigest()==old['vmConfigSha256']
import subprocess
canonical=subprocess.check_output(['/usr/bin/plutil','-convert','xml1','-o','-','-'],input=current,timeout=12)
assert hashlib.sha256(canonical).hexdigest()==new['vmConfigCanonicalSha256']
fd,name=tempfile.mkstemp(prefix='.config-pin-upgrade-',dir=p.parent)
try:
 os.fchmod(fd,0o644);os.write(fd,(json.dumps(new,sort_keys=True,indent=2)+chr(10)).encode());os.fsync(fd);os.close(fd);fd=None
 after=p.lstat();assert (s.st_dev,s.st_ino,s.st_mtime_ns,s.st_ctime_ns)==(after.st_dev,after.st_ino,after.st_mtime_ns,after.st_ctime_ns) and p.read_bytes()==raw
 assert config.read_bytes()==current
 os.replace(name,p);d=os.open(p.parent,os.O_RDONLY);os.fsync(d);os.close(d)
finally:
 if fd is not None:os.close(fd)
 if os.path.exists(name):os.unlink(name)
"""
                    run(['/usr/bin/sudo','-n','/usr/bin/python3','-I','-S','-c',replacement],json.dumps({'previousSha256':hashlib.sha256(previous_bytes).hexdigest(),'record':record}).encode(),256)
                    canonical(target,0)
                    if json.loads(target.read_bytes()) != record: raise RuntimeError('Config pin upgrade differs')
        else:
            # Root-only directory and atomic exclusive link prevent replacement of
            # an existing artifact. No password or privileged credential is input.
            command = 'set -eu; umask 077; d="/Library/Application Support/Aglit AI/managed"; t=$(/usr/bin/mktemp "$d/.host-enrollment.XXXXXXXX"); trap \'/bin/rm -f "$t"\' EXIT; /bin/cat > "$t"; /bin/chmod 644 "$t"; /bin/ln -h "$t" "$d/host-vm-enrollment.json"'
            run(['/usr/bin/sudo','-n','/bin/sh','-c',command],encoded,256)
            canonical(target,0)
            if target.read_bytes() != encoded: raise RuntimeError('Installed enrollment differs')
    sys.stdout.write(json.dumps({'enrollment':record,'installed':request['install']},separators=(',',':')))

if __name__ == '__main__':
    try: main()
    except Exception as error:
        code = getattr(error, 'errno', None)
        category = {2:'ENOENT', 13:'EACCES', 1:'EPERM', 17:'EEXIST', 28:'ENOSPC'}.get(code, 'native-check-failed')
        sys.stderr.write(json.dumps({'phase': phase, 'errorClass': category}, separators=(',',':'))+'\n')
        sys.exit(1)
