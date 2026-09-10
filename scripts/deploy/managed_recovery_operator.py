"""Shared, operator-authenticated manager SSH grant transport for macOS/Windows."""
import base64
import json
import re
import shlex
import subprocess

BASE_SSH = ['ssh', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=10']
IDENTITY_SOURCE = '''import base64,hashlib,json,pathlib,subprocess,sys
c=json.loads(base64.b64decode(sys.argv[1]));h=pathlib.Path.home()
p=subprocess.run(["openssl","pkey","-in",str(h/"Library/Application Support/Aglit AI/app-rsa-key.pem"),"-pubout","-outform","DER"],check=True,capture_output=True).stdout
if hashlib.sha256(p).hexdigest()!=c["fingerprint"]: raise SystemExit("Manager runtime identity mismatch")
'''


def run(argv, text=None, timeout=60):
    result = subprocess.run(argv, input=text, capture_output=True, text=True, timeout=timeout)
    if result.returncode:
        raise RuntimeError('Recovery transport/setup failed: ' + result.stderr[-1600:])
    return result.stdout.strip()


class ManagerTransport:
    def __init__(self, args, manager, target_host):
        self.alias = 'aglit-recovery-' + args.target_device_id
        self.target_host = target_host
        self.ssh = BASE_SSH + ['-o', 'HostKeyAlias=' + args.manager_host_key_alias,
            '-J', args.manager_jump_host, args.manager_ssh_host]
        self.identity = {'fingerprint': manager['deviceIdentity']['publicKeyFingerprint'], 'alias': self.alias}

    def python(self, source, config=None):
        config = {**self.identity, **(config or {})}
        encoded = base64.b64encode(json.dumps(config).encode()).decode()
        return run(self.ssh + ['python3 - ' + shlex.quote(encoded)], IDENTITY_SOURCE + source)

    def preflight(self, revoke=False):
        source = '' if revoke else '''import socket
with socket.create_connection((c["targetHost"],22),timeout=10) as connection:
 connection.settimeout(10)
 if not connection.recv(255).startswith(b"SSH-"): raise SystemExit("Registered target host did not present an SSH banner")
'''
        self.python(source, {'targetHost': self.target_host.split('@')[1]})

    def public_key(self, resume=False):
        key = self.python('''r=h/".ssh/aglit-managed-recovery"/c["alias"]
if r.exists() and not c["resume"]: raise SystemExit("Existing manager grant; inspect before reprovisioning")
if not r.exists():
 r.mkdir(parents=True,mode=0o700)
 subprocess.run(["ssh-keygen","-q","-t","ed25519","-N","","-C",c["alias"],"-f",str(r/"identity")],check=True)
print((r/"identity.pub").read_text().strip())
''', {'resume': resume})
        if not re.fullmatch(r'ssh-ed25519 [A-Za-z0-9+/=]+ ' + self.alias, key):
            raise ValueError('Unexpected manager grant public key')
        return key

    def remove(self):
        self.python('''r=h/".ssh/aglit-managed-recovery"/c["alias"]
for name in ["identity","identity.pub","known_hosts","config"]: (r/name).unlink(missing_ok=True)
r.rmdir()
''')

    def configure(self, guest_ip, runtime_user, guest_host_key):
        host_user, host_name = self.target_host.split('@')
        # Reuse the operator's existing host pin, never unauthenticated keyscan.
        known = run(['ssh-keygen', '-F', host_name])
        host_keys = [line.split()[1:3] for line in known.splitlines() if not line.startswith('#')]
        host_keys = [pair for pair in host_keys if len(pair) == 2]
        guest_key = guest_host_key.split()[:2]
        if not host_keys or len(guest_key) != 2 or guest_key[0] != 'ssh-ed25519':
            raise ValueError('Verified host/guest SSH identity is missing')
        self.python('''import os
r=h/".ssh/aglit-managed-recovery"/c["alias"]; relay=c["alias"]+"-host"
known="".join(relay+" "+" ".join(k)+"\\n" for k in c["hostKeys"])+c["alias"]+" "+" ".join(c["guestKey"])+"\\n"
(r/"known_hosts").write_text(known)
common="  IdentityFile "+str(r/"identity")+"\\n  IdentitiesOnly yes\\n  BatchMode yes\\n  StrictHostKeyChecking yes\\n  UserKnownHostsFile "+str(r/"known_hosts")+"\\n  ForwardAgent no\\n  ConnectTimeout 10\\n"
cfg="Host "+relay+"\\n  HostName "+c["host"]+"\\n  User "+c["hostUser"]+"\\n  HostKeyAlias "+relay+"\\n"+common
cfg+="Host "+c["alias"]+"\\n  HostName "+c["guestIp"]+"\\n  User "+c["runtimeUser"]+"\\n  HostKeyAlias "+c["alias"]+"\\n  ProxyCommand ssh -F "+str(r/"config")+" -W %h:%p "+relay+"\\n"+common
(r/"config").write_text(cfg);os.chmod(r/"config",0o600)
''', {'host': host_name, 'hostUser': host_user, 'guestIp': guest_ip,
            'runtimeUser': runtime_user, 'hostKeys': host_keys, 'guestKey': guest_key})

    def verify(self):
        command = 'ssh -F ~/.ssh/aglit-managed-recovery/' + self.alias + '/config ' + self.alias + ' identity'
        proof = json.loads(run(self.ssh + [command]))
        if not proof.get('success'):
            raise ValueError('Grant installed but real manager SSH identity validation failed')
        return proof
