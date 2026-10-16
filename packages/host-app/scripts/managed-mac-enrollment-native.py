#!/usr/bin/env python3
"""Private source-only administrative enrollment worker; stdin carries public registry metadata."""
import base64, hashlib, json, os, pathlib, re, secrets, stat, subprocess, sys, tempfile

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
    if sorted(request) != ['deviceId','devicePublicKey','guestIdentityFile','guestKnownHostsFile','guestUser','hostDns','install','vmName']:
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
    step('tart-publisher')
    tart = None
    for app in [home/'Applications/tart.app', pathlib.Path('/Applications/tart.app')]:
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
    sdk_command = 'set -eu; f="$HOME/Library/Application Support/Aglit AI/ipc/sdk-ipc.json"; test -f "$f"; test ! -L "$f"; test "$(/usr/bin/stat -f %u "$f")" = "$(/usr/bin/id -u)"; test "$(/usr/bin/stat -f %Lp "$f")" = 600; /usr/bin/plutil -extract httpBaseUrl raw -o - "$f"'
    from urllib.parse import urlparse
    runtime = urlparse(run(ssh+[sdk_command],limit=256).decode().strip())
    if runtime.scheme != 'http' or runtime.hostname not in ['localhost','127.0.0.1'] or runtime.username or runtime.password or runtime.path not in ['', '/'] or runtime.query or runtime.fragment or not runtime.port:
        raise RuntimeError('Existing guest SDK stable loopback runtime required')
    step('enrollment-record')
    current_alias = vm_alias.lstat()
    if vm_alias.resolve(strict=True) != vm_directory or current_alias.st_uid != uid or current_alias.st_ino != alias_stat.st_ino or current_alias.st_dev != alias_stat.st_dev or config.read_bytes() != config_bytes:
        raise RuntimeError('Original VM changed during enrollment')
    record = {'kind':'aglit-managed-mac-host-enrollment-v1','uid':uid,'physicalHostUuid':uuids[0].upper(),'vmDirectory':str(vm_directory),'vmConfigSha256':hashlib.sha256(config_bytes).hexdigest(),'deviceId':request['deviceId'],'devicePublicKey':request['devicePublicKey'],'options':{'vmId':request['vmName'],'sshUser':request['guestUser'],'sshIdentityFile':request['guestIdentityFile'],'sshKnownHostsFile':request['guestKnownHostsFile'],'guestApiPort':runtime.port}}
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
            if json.loads(target.read_bytes()) != record: raise RuntimeError('Differing enrollment preserved; explicit reviewed replacement required')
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
