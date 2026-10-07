#!/usr/bin/env python3
"""Host-local provisioning called by the existing managed Mac SSH adapter."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

def provision(payload):
    node = shutil.which("node")
    tart = shutil.which("tart")
    if not node or not tart:
        raise RuntimeError("Host recovery requires installed Node and Tart")
    staging = Path.home() / ".aglit-vm-recovery-provisioning"
    staging.mkdir(mode=0o700, exist_ok=True)
    staging.chmod(0o700)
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
        provision(json.load(sys.stdin))
    except Exception:
        print("Host VM recovery provisioning failed", file=sys.stderr)
        sys.exit(1)
