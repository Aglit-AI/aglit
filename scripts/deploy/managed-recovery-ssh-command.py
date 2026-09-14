#!/usr/bin/env python3
"""Forced SSH command for explicitly provisioned, device diagnostics and explicitly granted repair."""
import datetime
import hashlib
import json
import os
import signal
import resource
import re
import tempfile
from pathlib import Path
import subprocess
import sys

COMMANDS = {
    "disk": [["/bin/df", "-h", "/"]],
    "memory": [["/usr/bin/memory_pressure", "-Q"], ["/usr/sbin/sysctl", "vm.swapusage"]],
    # comm deliberately excludes command arguments, which may contain credentials.
    "processes": [["/bin/ps", "-axo", "pid,ppid,user,lstart,rss,pcpu,comm"]],
    "identity": [["/bin/hostname"]],
}


def verify_grant(grant):
    if (not isinstance(grant, dict) or not re.fullmatch(r"[a-f0-9]{16}", grant.get("targetDeviceId", "")) or
            not re.fullmatch(r"[a-f0-9]{16}", grant.get("managerDeviceId", "")) or
            grant["targetDeviceId"] == grant["managerDeviceId"] or grant.get("revoked")):
        raise ValueError("invalid_recovery_grant")
    if grant.get("transport") == "host-forward":
        key = Path.home() / "Library/Application Support/Aglit AI/app-rsa-key.pem"
        if grant.get("runtimeKeyPath") != str(key):
            raise ValueError("runtime_user_mismatch")
        public = subprocess.run(["/usr/bin/openssl", "pkey", "-in", str(key), "-pubout", "-outform", "DER"],
                                check=True, capture_output=True, timeout=10).stdout
        if hashlib.sha256(public).hexdigest() != grant.get("publicKeyFingerprint"):
            raise ValueError("runtime_identity_mismatch")


def execute(action, runner=subprocess.run, grant=None):
    if action != "health" and action not in COMMANDS:
        repair_enabled = bool(grant and grant.get("allowRepair") and not grant.get("revoked"))
        return {"success": False, "error": "recovery_action_denied",
                "allowedActions": ["health", *COMMANDS, *(["exec"] if repair_enabled else [])],
                **({"repairSyntax": 'exec ["/absolute/executable", "argument"]'}
                   if repair_enabled else {})}, 126
    results = {}
    for name in (COMMANDS if action == "health" else [action]):
        results[name] = []
        for argv in COMMANDS[name]:
            try:
                result = runner(argv, capture_output=True, text=True, timeout=15,
                                env={"PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LC_ALL": "C"})
                output = result.stdout
                if name == "processes":
                    lines = output.splitlines()
                    # Keep the header and 40 highest-RSS processes; never return an unbounded inventory.
                    output = "\n".join(lines[:1] + sorted(
                        lines[1:], key=lambda line: int(line.split()[8]), reverse=True)[:40])
                results[name].append({"exitCode": result.returncode, "output": output[:32768],
                                      "error": result.stderr[:2048]})
            except (subprocess.TimeoutExpired, OSError, ValueError):
                results[name].append({"exitCode": -1, "error": "diagnostic_unavailable"})
    success = all(item["exitCode"] == 0 for group in results.values() for item in group)
    return {"success": success, "diagnostics": results}, 0 if success else 1


def repair_argv(action, grant):
    if not grant.get("allowRepair") or grant.get("revoked") or not action.startswith("exec "):
        raise ValueError("repair_not_authorized")
    args = json.loads(action[5:])
    if (not isinstance(args, list) or not 1 <= len(args) <= 64 or
            not all(isinstance(arg, str) and len(arg) <= 8192 and "\0" not in arg for arg in args) or
            not args[0].startswith("/")):
        raise ValueError("invalid_repair_argv")
    return args


def repair(action, grant):
    try:
        argv = repair_argv(action, grant)
    except (ValueError, TypeError):
        return {"success": False, "error": "repair_action_denied"}, 126
    # File-backed output prevents a noisy process from exhausting the SSH runtime.
    # A separate process group lets timeout cleanup include spawned children.
    with tempfile.TemporaryFile() as out, tempfile.TemporaryFile() as err:
        try:
            child = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=out, stderr=err,
                start_new_session=True, cwd=str(Path.home()),
                preexec_fn=lambda: resource.setrlimit(resource.RLIMIT_FSIZE, (1048576, 1048576)),
                env={"PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LC_ALL": "C", "HOME": str(Path.home())})
            timed_out = False
            try:
                code = child.wait(timeout=30)
            except subprocess.TimeoutExpired:
                timed_out = True
                os.killpg(child.pid, signal.SIGKILL)
                code = child.wait()
            out.seek(0); err.seek(0)
            return {"success": code == 0 and not timed_out, "exitCode": code,
                    "timedOut": timed_out, "output": out.read(32768).decode(errors="replace"),
                    "error": err.read(4096).decode(errors="replace")}, 0 if code == 0 and not timed_out else 1
        except OSError:
            return {"success": False, "error": "repair_execution_unavailable"}, 1


def main():
    action = os.environ.get("SSH_ORIGINAL_COMMAND", "")
    grant_path = Path(__file__).parent / "grant.json"
    try:
        grant = json.loads(grant_path.read_text())
        verify_grant(grant)
    except (OSError, ValueError, TypeError, subprocess.SubprocessError):
        print(json.dumps({"success": False, "error": "recovery_grant_unavailable"}))
        return 126
    if grant.get("revoked"):
        result, status = {"success": False, "error": "grant_revoked"}, 126
    else:
        result, status = repair(action, grant) if action.startswith("exec ") else execute(action, grant=grant)
    audit = Path(__file__).parent / "audit.jsonl"
    # Bounded operational audit; rejected commands are never recorded verbatim.
    if audit.exists() and audit.stat().st_size > 262144:
        audit.replace(audit.with_suffix(".previous.jsonl"))
    record = {"timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
              "action": "repair" if action.startswith("exec ") and grant.get("allowRepair") else action if action in COMMANDS or action == "health" else "denied",
              "success": result["success"]}
    with audit.open("a") as stream:
        os.chmod(audit, 0o600)
        stream.write(json.dumps(record) + "\n")
    print(json.dumps(result))
    return status


if __name__ == "__main__":
    sys.exit(main())
