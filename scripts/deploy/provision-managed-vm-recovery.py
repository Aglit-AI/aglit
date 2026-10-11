#!/usr/bin/env python3
"""Host-local provisioning called by the existing managed Mac SSH adapter."""
import json
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import sys

def provision(payload, bundled_node=None):
    node = shutil.which("node")
    tart = shutil.which("tart")
    if not tart:
        raise RuntimeError("Host recovery requires installed Tart")
    staging = Path.home() / ".aglit-vm-recovery-provisioning"
    staging.mkdir(mode=0o700, exist_ok=True)
    staging.chmod(0o700)
    if not node:
        if not bundled_node or not os.access(bundled_node, os.X_OK):
            raise RuntimeError("Host recovery requires Node or an executable sealed bundled Node")
        source = Path(bundled_node).resolve(strict=True)
        digest = hashlib.sha256(source.read_bytes()).hexdigest()
        runtime = staging / "runtimes" / digest
        runtime.mkdir(parents=True, mode=0o700, exist_ok=True)
        node = runtime / "node"
        if not node.exists():
            shutil.copyfile(source, node)
            node.chmod(0o700)
        if hashlib.sha256(node.read_bytes()).hexdigest() != digest:
            raise RuntimeError("Host recovery bundled Node copy differs")
        # The poller must retain a stable executable after the mutable payload
        # cache is replaced by the next deployment.
        subprocess.run([str(node), "--version"], check=True, timeout=10,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for name, field in [("managed-vm-recovery.cjs", "pollerSource"), ("install-managed-vm-recovery.cjs", "installerSource")]:
        (staging / name).write_text(payload[field])
        (staging / name).chmod(0o600)
    # Device keys stay in the authenticated host's stdin and private local key files.
    request = {key: payload[key] for key in ("apiOrigin", "guestTargets")}
    request["hypervisor"] = os.path.realpath(tart)
    subprocess.run([os.path.realpath(node), str(staging / "install-managed-vm-recovery.cjs")],
                   input=json.dumps(request), text=True, check=True, timeout=60)

if __name__ == "__main__":
    try:
        provision(json.load(sys.stdin), sys.argv[1] if len(sys.argv) > 1 else None)
    except Exception:
        print("Host VM recovery provisioning failed", file=sys.stderr)
        sys.exit(1)
