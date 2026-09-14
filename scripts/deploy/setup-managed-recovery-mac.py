"""Manager-originated macOS recovery through a restricted owning-host SSH hop."""
import base64
import ipaddress
import json
from pathlib import Path
import re
import shlex
from managed_recovery_operator import BASE_SSH, ManagerTransport, bootstrap_operator_ssh, run


def mac_setup(args, root):
    registry = json.loads((root / 'packages/public-api/src/worker/managed-device-registry.json').read_text())

    def device(device_id):
        matches = [d for d in registry if d.get('deviceId') == device_id and d.get('platform') == 'mac']
        if len(matches) != 1 or not matches[0].get('deviceIdentity', {}).get('publicKeyFingerprint'):
            raise ValueError('Requires an exact registered macOS runtime identity')
        return matches[0]

    target, manager = device(args.target_device_id), device(args.manager_device_id)
    if (args.target_device_id == args.manager_device_id or
            args.mac_target_host.split('@')[-1] != (target.get('rolloutHostDns') or target.get('dns')) or
            target.get('runtimeTarget', 'vm') != 'vm' or
            not re.fullmatch(r'[A-Za-z0-9_-]+@[0-9.]+', args.mac_target_ssh_host or '') or
            not re.fullmatch(r'[A-Za-z0-9_-]+', args.mac_target_host_key_alias or '')):
        raise ValueError('Explicit registered macOS host, guest, and pinned alias are required')
    runtime_user, guest_ip = args.mac_target_ssh_host.split('@')
    if not ipaddress.ip_address(guest_ip).is_private:
        raise ValueError('Guest SSH must use the owning host private network')
    if args.bootstrap_operator_ssh:
        bootstrap_operator_ssh(manager, args.manager_jump_host, args.manager_ssh_host.split('@')[0])
        bootstrap_operator_ssh(target, args.mac_target_host, runtime_user)
    transport = ManagerTransport(args, manager, args.mac_target_host)
    transport.preflight(revoke=args.revoke)
    guest_ssh = BASE_SSH + ['-o', 'HostKeyAlias=' + args.mac_target_host_key_alias,
        '-J', args.mac_target_host, args.mac_target_ssh_host]
    config = {'targetDeviceId': args.target_device_id, 'managerDeviceId': args.manager_device_id,
        'fingerprint': target['deviceIdentity']['publicKeyFingerprint'], 'alias': transport.alias,
        'allowRepair': bool(args.allow_repair), 'resume': bool(args.resume or args.revoke),
        'revoke': bool(args.revoke), 'preflight': True, 'guestIp': guest_ip,
        'handler': base64.b64encode((root / 'scripts/deploy/managed-recovery-ssh-command.py').read_bytes()).decode()}
    guest_source = '''import base64,hashlib,ipaddress,json,os,pathlib,shlex,subprocess,sys
c=json.loads(base64.b64decode(sys.argv[1]));h=pathlib.Path.home()
k=h/"Library/Application Support/Aglit AI/app-rsa-key.pem"
p=subprocess.run(["/usr/bin/openssl","pkey","-in",str(k),"-pubout","-outform","DER"],check=True,capture_output=True).stdout
if hashlib.sha256(p).hexdigest()!=c["fingerprint"]: raise SystemExit("Target runtime identity mismatch")
source=os.environ.get("SSH_CONNECTION","").split()
if not source or not ipaddress.ip_address(source[0]).is_private: raise SystemExit("Expected owning-host private SSH hop")
r=h/".aglit-ai/managed-recovery"/c["managerDeviceId"];gp=r/"grant.json";existing=None
if gp.exists():
 existing=json.loads(gp.read_text())
 if (not c["resume"] or existing.get("transport")!="host-forward" or
     existing.get("targetDeviceId")!=c["targetDeviceId"] or existing.get("managerDeviceId")!=c["managerDeviceId"] or
     existing.get("publicKeyFingerprint")!=c["fingerprint"] or (existing.get("revoked") and not c["revoke"])):
  raise SystemExit("Existing grant scope differs; refusing overwrite")
 if not c["preflight"] and existing.get("managerPublicKey")!=c["managerPublicKey"]:
  raise SystemExit("Existing manager public key differs")
hostkey=pathlib.Path("/etc/ssh/ssh_host_ed25519_key.pub").read_text().strip()
if c["preflight"]:
 print(json.dumps({"success":True,"preflight":True,"hostKey":hostkey,"sourceIp":source[0]}));sys.exit(0)
ak=h/".ssh/authorized_keys";lines=ak.read_text().splitlines() if ak.exists() else []
if c["revoke"]:
 if not existing: raise SystemExit("Exact existing grant required")
 existing["revoked"]=True;gp.write_text(json.dumps(existing,indent=2))
 ak.write_text("\\n".join(line for line in lines if line!=existing["authorization"])+"\\n")
else:
 r.mkdir(parents=True,mode=0o700,exist_ok=True);os.chmod(r,0o700)
 handler=r/"command.py";handler.write_bytes(base64.b64decode(c["handler"]));os.chmod(handler,0o700)
 forced=shlex.join([sys.executable,str(handler)]).replace('"','\\\\"')
 authorization='restrict,from="'+source[0]+'",command="'+forced+'" '+c["managerPublicKey"]
 if existing and existing.get("authorization")!=authorization: raise SystemExit("Existing host-source restriction differs")
 if authorization not in lines: lines.append(authorization)
 ak.parent.mkdir(mode=0o700,exist_ok=True)
 grant={"targetDeviceId":c["targetDeviceId"],"managerDeviceId":c["managerDeviceId"],"transport":"host-forward",
  "publicKeyFingerprint":c["fingerprint"],"runtimeKeyPath":str(k),"managerPublicKey":c["managerPublicKey"],
  "alias":c["alias"],"authorization":authorization,"allowRepair":bool(c["allowRepair"] or (existing and existing.get("allowRepair"))),
  "revoked":False,"authorizationSource":"explicit authenticated operator provisioning"}
 gp.write_text(json.dumps(grant,indent=2));os.chmod(gp,0o600)
 ak.write_text("\\n".join(lines)+"\\n")
os.chmod(ak,0o600)
print(json.dumps({"success":True,"hostKey":hostkey,"sourceIp":source[0],"revoked":c["revoke"],
 "allowRepair":False if c["revoke"] else grant["allowRepair"]}))
'''

    def guest_setup():
        encoded = base64.b64encode(json.dumps(config).encode()).decode()
        return json.loads(run(guest_ssh + ['python3 - ' + shlex.quote(encoded)], guest_source))

    preflight = guest_setup()
    if args.preflight:
        print(json.dumps({'success': True, 'preflight': True, 'targetDeviceId': args.target_device_id,
            'managerDeviceId': args.manager_device_id}))
        return
    config['managerPublicKey'] = transport.public_key(resume=bool(args.resume or args.revoke))
    config['preflight'] = False
    result = guest_setup()
    authorization = ('restrict,port-forwarding,permitopen="' + guest_ip +
        ':22",command="/usr/bin/false" ' + config['managerPublicKey'])
    # Managed transport hosts need no developer tools. Use macOS system Perl,
    # rather than /usr/bin/python3, which can launch an interactive CLT installer.
    host_source = r'''use strict; use warnings; use File::Path qw(make_path);
my ($line, $revoke) = @ARGV;
my $directory = "$ENV{HOME}/.ssh";
my $file = "$directory/authorized_keys";
make_path($directory, {mode => 0700}) unless -d $directory;
my @lines;
if (-e $file) { open(my $in, '<', $file) or die "Cannot read SSH authorizations";
  @lines = <$in>; close($in); chomp @lines; }
@lines = grep { $_ ne $line } @lines;
push @lines, $line unless $revoke eq '1';
open(my $out, '>', $file) or die "Cannot write SSH authorizations";
chmod 0600, $file or die "Cannot secure SSH authorizations";
print $out join("\n", @lines), "\n"; close($out) or die "Cannot save SSH authorizations";
print "{\"success\":true}\n";
'''
    run(BASE_SSH + [args.mac_target_host,
        '/usr/bin/perl - ' + shlex.quote(authorization) + ' ' + ('1' if args.revoke else '0')], host_source)
    if args.revoke:
        transport.remove()
        print(json.dumps({'success': True, 'revoked': True, 'targetDeviceId': args.target_device_id}))
        return
    transport.configure(guest_ip, runtime_user, result['hostKey'])
    print(json.dumps({'success': True, 'targetDeviceId': args.target_device_id,
        'managerDeviceId': args.manager_device_id, 'allowRepair': result['allowRepair'], 'proof': transport.verify()}))
