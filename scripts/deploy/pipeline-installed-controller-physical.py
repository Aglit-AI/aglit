#!/usr/bin/python3
"""Read-only original physical VM and Tart-address guest identity attestation.

Invoked through existing strict SSH. Never installs, starts, stops or modifies a VM.
The existing canonical maintenance module owns native enrollment/Tart/VZ admission.
"""
import base64
import importlib.util
import ipaddress
import json
import os
import pathlib
import pwd
import shlex
import stat
import sys


GUEST = r'''
import base64,json,os,pathlib,re,stat,subprocess,sys
nonce=sys.stdin.buffer.read(65);assert len(nonce)==64
home=pathlib.Path.home();key=home/'Library/Application Support/Aglit AI/app-rsa-key.pem'
assert key.resolve()==key
before=os.lstat(key);assert stat.S_ISREG(before.st_mode) and before.st_uid==os.getuid() and before.st_nlink==1 and not before.st_mode&0o077 and 0<before.st_size<=16384
fd=os.open(key,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
try:
 s=os.fstat(fd);assert stat.S_ISREG(s.st_mode) and s.st_uid==os.getuid() and s.st_nlink==1 and not s.st_mode&0o077 and 0<s.st_size<=16384
 stamp=lambda s:(s.st_dev,s.st_ino,s.st_uid,s.st_mode,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
 assert stamp(before)==stamp(s)==stamp(os.lstat(key))
 model=subprocess.run(['/usr/sbin/sysctl','-n','hw.model'],capture_output=True,text=True,timeout=5,check=True).stdout.strip();assert model.startswith('VirtualMac')
 text=subprocess.run(['/usr/sbin/ioreg','-rd1','-c','IOPlatformExpertDevice'],capture_output=True,text=True,timeout=5,check=True).stdout
 uuids=re.findall(r'"IOPlatformUUID"\s*=\s*"([A-Fa-f0-9-]{36})"',text);assert len(uuids)==1
 signature=subprocess.run(['/usr/bin/openssl','dgst','-sha256','-sign','/dev/fd/'+str(fd)],input=nonce+b'\n'+uuids[0].upper().encode(),stdout=subprocess.PIPE,stderr=subprocess.PIPE,pass_fds=(fd,),timeout=15,check=True).stdout
 assert 128<=len(signature)<=8192 and stamp(s)==stamp(os.fstat(fd))==stamp(os.lstat(key)) and key.resolve()==key
 print(json.dumps({'hardwareUuid':uuids[0].upper(),'signature':base64.b64encode(signature).decode()}))
finally:os.close(fd)
'''


def main():
    request = json.load(sys.stdin)
    assert set(request) == {'source', 'deviceId', 'fingerprint', 'vmId', 'nonce'}
    namespace = {'__name__': 'installed_baseline_readonly'}
    exec(compile(request['source'], '<canonical-maintenance>', 'exec'), namespace)
    g = namespace
    value = {'owner': {'uid': os.getuid()}, 'original': {
        'deviceId': request['deviceId'], 'deviceFingerprint': request['fingerprint'], 'vmId': request['vmId']}}
    paths = {'home': pathlib.Path(pwd.getpwuid(os.getuid()).pw_dir)}
    vm = g['vm_admission'](value, paths)
    pair = g['original_vm_processes'](value, vm)
    tart = g['kernel_executable'](pair['tart']['pid'])
    metadata = json.loads(g['run']([tart, 'get', request['vmId'], '--format', 'json'], maximum=65536))
    assert metadata.get('Running') is True
    address = g['run']([tart, 'ip', request['vmId']], maximum=256).decode().strip()
    assert ipaddress.ip_address(address).version == 4 and address.startswith(('192.168.', '10.'))
    enrollment = g['load'](g['file_bytes'](g['ENROLLMENT']))
    options = enrollment['options']
    for key in ['sshIdentityFile', 'sshKnownHostsFile']:
        path = pathlib.Path(options[key])
        g['identity'](path, os.getuid(), private=key == 'sshIdentityFile')
    assert g['re'].fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}', options['sshUser'])
    known = options['sshKnownHostsFile'].replace('\\', '\\\\').replace('"', '\\"')
    args = ['/usr/bin/ssh', '-F', '/dev/null', '-T', '-o', 'GlobalKnownHostsFile=/dev/null',
            '-o', 'IdentityAgent=none', '-o', 'PasswordAuthentication=no', '-o', 'KbdInteractiveAuthentication=no',
            '-o', 'ForwardAgent=no', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8',
            '-o', 'StrictHostKeyChecking=yes', '-o', 'UserKnownHostsFile="'+known+'"',
            '-i', options['sshIdentityFile'], '-o', 'IdentitiesOnly=yes', '-o', 'HostKeyAlias=aglit-guest-'+request['vmId'],
            options['sshUser']+'@'+address, '/usr/bin/python3 -c '+shlex.quote(GUEST)]
    nonce = base64.b64decode(request['nonce'], validate=True)
    assert len(nonce) == 64
    guest = json.loads(g['run'](args, nonce, 16384))
    assert set(guest) == {'hardwareUuid', 'signature'}
    assert g['re'].fullmatch(r'[A-F0-9]{8}-(?:[A-F0-9]{4}-){3}[A-F0-9]{12}', guest['hardwareUuid'])
    signature = base64.b64decode(guest['signature'], validate=True)
    assert 128 <= len(signature) <= 8192
    assert g['vm_admission'](value, paths) == vm
    g['original_vm_processes'](value, vm, pair)
    hardware = g['native_host']()
    assert hardware == g['native_host']()
    proof = {'vm': vm, 'processes': pair}
    print(json.dumps({'hardwareUuid': hardware, 'vmProofSha256': g['sha'](g['encode'](proof)),
                      'guestHardwareUuid': guest['hardwareUuid'], 'signature': guest['signature']}))


if __name__ == '__main__':
    main()
