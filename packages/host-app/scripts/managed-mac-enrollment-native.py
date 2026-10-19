#!/usr/bin/env python3
"""Private source-only administrative enrollment worker; stdin carries public registry metadata."""
import base64, hashlib, json, os, pathlib, re, secrets, shlex, stat, subprocess, sys, tempfile

PHASES = ('input', 'native-host', 'host-assignment', 'hardware', 'vm-config',
          'tart-publisher', 'vm-state', 'ssh-custody', 'guest-identity-proof',
          'guest-runtime-port', 'enrollment-record', 'install-parents', 'install-record')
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

def main():
    raw = sys.stdin.buffer.read(32769)
    if len(raw) > 32768: raise RuntimeError('Bounded request required')
    request = json.loads(raw)
    if sorted(k for k in request if k != 'upgradeConfigPin') != ['deviceId','devicePublicKey','guestIdentityFile','guestKnownHostsFile','guestUser','hostDns','install','vmName'] or not isinstance(request.get('upgradeConfigPin', False), bool):
        raise RuntimeError('Closed enrollment request required')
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
