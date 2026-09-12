#!/usr/bin/env python3
"""Provision an explicit operator-authorized manager -> local guest diagnostic grant.

Uses the existing operator SSH transport in reverse; neither the manager nor the
target needs new tailnet ingress policy. Run on the target guest, never its host.
"""
import argparse
import base64
import getpass
import json
import os
from pathlib import Path
import plistlib
import re
import shlex
import shutil
import subprocess
import sys
import time


def run(argv, **kwargs):
    kwargs.setdefault("timeout", 45)
    return subprocess.run(argv, check=True, capture_output=True, text=True, **kwargs).stdout.strip()


def identity_public(path):
    return run(["/usr/bin/openssl", "pkey", "-in", str(path), "-pubout"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target-device-id", required=True)
    parser.add_argument("--manager-device-id", required=True)
    parser.add_argument("--manager-ssh-host", required=True)
    parser.add_argument("--manager-jump-host", required=True)
    parser.add_argument("--manager-host-key-alias", required=True)
    parser.add_argument("--port", required=True, type=int)
    parser.add_argument("--allow-repair", action="store_true", help="Explicitly grant user-level bounded argv execution on this target guest")
    parser.add_argument("--revoke", action="store_true", help="Revoke this exact diagnostic grant and callback")
    parser.add_argument("--windows-target-host", help="Operator SSH user@host for the registered Windows Hyper-V host")
    parser.add_argument("--windows-runtime-user", default="User", help="Explicit existing Windows application runtime user")
    parser.add_argument("--mac-target-host", help="Operator SSH user@host for manager-originated macOS recovery")
    parser.add_argument("--mac-target-ssh-host", help="Explicit macOS runtime user@private-guest-ip")
    parser.add_argument("--mac-target-host-key-alias", help="Existing pinned macOS guest SSH alias")
    parser.add_argument("--bootstrap-operator-ssh", action="store_true", help="Authorize the existing operator public key through registered Tart hosts before macOS grant setup")
    parser.add_argument("--preflight", action="store_true", help="Verify Windows target/manager identities without creating grants")
    parser.add_argument("--resume", action="store_true", help="Resume this exact partially provisioned Windows recovery grant")
    args = parser.parse_args()
    if args.bootstrap_operator_ssh and (not args.mac_target_host or args.preflight or args.revoke):
        parser.error("Operator SSH bootstrap requires macOS grant setup, not preflight or revoke")
    if (sys.platform != "darwin" and not args.windows_target_host) or not 49152 <= args.port <= 65535:
        parser.error("Requires a macOS target guest and a private port in 49152..65535")
    for value in [args.target_device_id, args.manager_device_id, args.manager_host_key_alias]:
        if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}", value):
            parser.error("Invalid scope/alias")
    for value in [args.manager_ssh_host, args.manager_jump_host]:
        if not re.fullmatch(r"[a-zA-Z0-9_-]+@[a-zA-Z0-9][a-zA-Z0-9.:-]*", value):
            parser.error("SSH targets must be explicit user@host values")
    if args.target_device_id == args.manager_device_id:
        parser.error("Manager and target must be distinct")
    root = Path(__file__).resolve().parents[2]
    if args.mac_target_host and args.windows_target_host:
        parser.error("Choose exactly one target platform")
    if args.mac_target_host:
        if not re.fullmatch(r"[a-zA-Z0-9_-]+@[a-zA-Z0-9][a-zA-Z0-9.:-]*", args.mac_target_host):
            parser.error("macOS host must be explicit user@host")
        import importlib.util
        spec = importlib.util.spec_from_file_location("mac_recovery", Path(__file__).with_name("setup-managed-recovery-mac.py"))
        adapter = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(adapter)
        adapter.mac_setup(args, root)
        return
    if args.windows_target_host:
        if not re.fullmatch(r"[a-zA-Z0-9_-]+@[a-zA-Z0-9][a-zA-Z0-9.:-]*", args.windows_target_host):
            parser.error("Windows host must be explicit user@host")
        import importlib.util
        spec = importlib.util.spec_from_file_location("windows_recovery", Path(__file__).with_name("setup-managed-recovery-windows.py"))
        adapter = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(adapter)
        adapter.windows_setup(args, root)
        return
    if args.preflight or args.resume:
        parser.error("--preflight/--resume require an operator target host")
    registry = json.loads((root / "packages/public-api/src/worker/managed-device-registry.json").read_text())

    def device(device_id):
        matches = [d for d in registry if d.get("deviceId") == device_id and d.get("platform") == "mac"]
        if len(matches) != 1 or not matches[0].get("deviceIdentity", {}).get("publicKey"):
            raise ValueError("Requires one registered macOS device with a seeded identity")
        return matches[0]

    target, manager = device(args.target_device_id), device(args.manager_device_id)
    home = Path.home()
    runtime_key = home / "Library/Application Support/Aglit AI/app-rsa-key.pem"
    if identity_public(runtime_key).strip() != target["deviceIdentity"]["publicKey"].strip():
        raise ValueError("Local runtime identity differs from selected target; refusing host/wrong-guest setup")
    ssh = ["/usr/bin/ssh", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
           "-o", "ConnectTimeout=10", "-o", "HostKeyAlias=" + args.manager_host_key_alias,
           "-o", "ProxyCommand=/usr/bin/ssh -o BatchMode=yes -o StrictHostKeyChecking=yes "
           "-o ConnectTimeout=10 -W %h:%p " + shlex.quote(args.manager_jump_host)]
    target_host_key = Path("/etc/ssh/ssh_host_ed25519_key.pub").read_text().split()
    if target_host_key[0] != "ssh-ed25519":
        raise ValueError("Expected local ED25519 SSH host identity")
    alias = "aglit-recovery-" + args.target_device_id
    grant_dir = home / ".aglit-ai/managed-recovery" / args.manager_device_id
    label = "ai.aglit.managed-recovery." + args.manager_device_id
    plist_path = home / "Library/LaunchAgents" / (label + ".plist")
    domain = "gui/" + str(os.getuid())
    if args.revoke:
        grant = json.loads((grant_dir / "grant.json").read_text())
        if (grant["targetDeviceId"], grant["managerDeviceId"], grant["port"]) != (
                args.target_device_id, args.manager_device_id, args.port):
            raise ValueError("Stored grant scope does not match requested revocation")
        # Revoke target authorization first, even if the callback or manager is offline.
        authorized_keys = home / ".ssh/authorized_keys"
        lines = authorized_keys.read_text().splitlines()
        authorized_keys.write_text("\n".join(line for line in lines if line != grant["authorization"]) + "\n")
        os.chmod(authorized_keys, 0o600)
        subprocess.run(["/bin/launchctl", "bootout", domain + "/" + label], capture_output=True)
        plist_path.unlink(missing_ok=True)
        grant["revoked"] = True
        (grant_dir / "grant.json").write_text(json.dumps(grant, indent=2))
        # Public scope only; remote paths are derived from the already validated alias.
        cleanup = '''import base64,pathlib,subprocess,sys
h=pathlib.Path.home()
p=subprocess.run(["/usr/bin/openssl","pkey","-in",str(h/"Library/Application Support/Aglit AI/app-rsa-key.pem"),"-pubout"],check=True,capture_output=True,text=True).stdout
if p.strip()!=base64.b64decode(sys.argv[2]).decode().strip(): raise SystemExit("Manager runtime identity mismatch")
r=h/".ssh/aglit-managed-recovery"/sys.argv[1]
for name in ["identity", "identity.pub", "known_hosts", "config"]:
 (r/name).unlink(missing_ok=True)
r.rmdir()
'''
        expected_public = base64.b64encode(manager["deviceIdentity"]["publicKey"].encode()).decode()
        run(ssh + [args.manager_ssh_host, "python3 - " + shlex.quote(alias) + " " + expected_public], input=cleanup)
        print(json.dumps({"success": True, "revoked": True, "managerDeviceId": args.manager_device_id}))
        return
    # Never interrupt an existing grant as a side effect of repeating setup.
    if plist_path.exists():
        existing = json.loads((grant_dir / "grant.json").read_text())
        if (existing.get("targetDeviceId"), existing.get("managerDeviceId"), existing.get("port")) != (
                args.target_device_id, args.manager_device_id, args.port) or existing.get("revoked"):
            raise ValueError("Existing grant scope differs; refusing update")
        if not args.allow_repair:
            raise ValueError("Recovery grant already exists; inspect/revoke it before reprovisioning")
        # Upgrade only this operator-selected grant, preserving keys and callback.
        shutil.copyfile(Path(__file__).with_name("managed-recovery-ssh-command.py"), grant_dir / "command.py")
        existing["allowRepair"] = True
        existing["capabilities"] = ["identity", "health", "disk", "memory", "processes", "exec"]
        (grant_dir / "grant.json").write_text(json.dumps(existing, indent=2))
        print(json.dumps({"success": True, "updated": True, "targetDeviceId": args.target_device_id,
                          "managerDeviceId": args.manager_device_id, "allowedActions": existing["capabilities"]}))
        return
    if grant_dir.exists():
        old_grant = json.loads((grant_dir / "grant.json").read_text())
        if not old_grant.get("revoked"):
            raise ValueError("Existing grant must be explicitly revoked before reprovisioning")
    config = {"publicKey": manager["deviceIdentity"]["publicKey"], "alias": alias,
              "hostKey": " ".join(target_host_key[:2]), "targetUser": getpass.getuser(), "port": args.port}
    # Only public metadata crosses this channel. The recovery private key is generated
    # on the manager and remains there. Identity verification precedes all remote writes.
    remote = '''import base64,json,os,pathlib,subprocess,sys
c=json.loads(base64.b64decode(sys.argv[1]));h=pathlib.Path.home()
p=subprocess.run(["/usr/bin/openssl","pkey","-in",str(h/"Library/Application Support/Aglit AI/app-rsa-key.pem"),"-pubout"],check=True,capture_output=True,text=True).stdout
if p.strip()!=c["publicKey"].strip(): raise SystemExit("Manager runtime identity mismatch")
r=h/".ssh/aglit-managed-recovery"/c["alias"]
if r.exists(): raise SystemExit("Manager grant exists; explicit revoke required")
r.mkdir(parents=True,mode=0o700);os.chmod(r.parent,0o700)
k=r/"identity"
subprocess.run(["/usr/bin/ssh-keygen","-q","-t","ed25519","-N","","-C",c["alias"],"-f",str(k)],check=True)
(r/"known_hosts").write_text(c["alias"]+" "+c["hostKey"]+"\\n")
cfg="Host "+c["alias"]+"\\n  HostName 127.0.0.1\\n  Port "+str(c["port"])+"\\n  User "+c["targetUser"]+"\\n  IdentityFile "+str(k)+"\\n  IdentitiesOnly yes\\n  BatchMode yes\\n  StrictHostKeyChecking yes\\n  HostKeyAlias "+c["alias"]+"\\n  UserKnownHostsFile "+str(r/"known_hosts")+"\\n  ForwardAgent no\\n  ConnectTimeout 10\\n"
(r/"config").write_text(cfg);os.chmod(r/"config",0o600)
print((r/"identity.pub").read_text().strip())
'''
    encoded = base64.b64encode(json.dumps(config).encode()).decode()
    public_key = run(ssh + [args.manager_ssh_host, "python3 - " + shlex.quote(encoded)], input=remote)
    if not re.fullmatch(r"ssh-ed25519 [A-Za-z0-9+/=]+ [a-zA-Z0-9_-]+", public_key):
        raise ValueError("Unexpected manager SSH public key")
    grant_dir.mkdir(parents=True, mode=0o700, exist_ok=True)
    os.chmod(grant_dir, 0o700)
    handler = grant_dir / "command.py"
    shutil.copyfile(Path(__file__).with_name("managed-recovery-ssh-command.py"), handler)
    os.chmod(handler, 0o700)
    forced = shlex.join([sys.executable, str(handler)]).replace('"', '\\"')
    authorization = 'restrict,from="127.0.0.1",command="' + forced + '" ' + public_key
    authorized_keys = home / ".ssh/authorized_keys"
    with authorized_keys.open("a") as stream:
        stream.write("\n" + authorization + "\n")
    os.chmod(authorized_keys, 0o600)
    grant = {"targetDeviceId": args.target_device_id, "managerDeviceId": args.manager_device_id,
             "port": args.port, "alias": alias, "authorization": authorization,
             "allowRepair": args.allow_repair,
             "capabilities": ["identity", "health", "disk", "memory", "processes"] + (["exec"] if args.allow_repair else []),
             "authorizationSource": "explicit authenticated operator provisioning"}
    (grant_dir / "grant.json").write_text(json.dumps(grant, indent=2))
    argv = ssh + ["-N", "-T", "-o", "ExitOnForwardFailure=yes", "-o", "ServerAliveInterval=15",
                  "-o", "ServerAliveCountMax=3", "-R", f"127.0.0.1:{args.port}:127.0.0.1:22",
                  args.manager_ssh_host]
    plist_path.parent.mkdir(parents=True, exist_ok=True)
    with plist_path.open("wb") as stream:
        plistlib.dump({"Label": label, "ProgramArguments": argv, "RunAtLoad": True,
                      "KeepAlive": True, "ThrottleInterval": 15,
                      "StandardOutPath": "/dev/null", "StandardErrorPath": "/dev/null"}, stream)
    run(["/bin/launchctl", "bootstrap", domain, str(plist_path)])
    verification = "ssh -F ~/.ssh/aglit-managed-recovery/" + alias + "/config " + alias + " identity"
    for attempt in range(10):
        try:
            proof = json.loads(run(ssh + [args.manager_ssh_host, verification]))
            if not proof.get("success"):
                raise ValueError("Recovery identity verification failed")
            break
        except subprocess.CalledProcessError:
            if attempt == 9:
                raise RuntimeError("Grant installed but SSH verification failed; inspect or revoke this exact grant")
            time.sleep(1)
    print(json.dumps({"success": True, "label": label, "targetDeviceId": args.target_device_id,
                      "managerDeviceId": args.manager_device_id, "allowedActions": grant["capabilities"],
                      "managerCommand": "ssh -F ~/.ssh/aglit-managed-recovery/" + alias +
                      "/config " + alias + " health"}))


if __name__ == "__main__":
    main()
