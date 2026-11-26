#!/usr/bin/env python3
"""Permission setup for a CLI-installed Mac mini computer.

The guest runs the ordinary Computer Use runtime that the CLI installed, not a
packaged Desktop baseline, so there is no Desktop receipt or consent helper to
prepare. Setup only does what a person would otherwise click through in System
Settings: Screen Recording, system audio, Accessibility and input for the
runtime, its Screen Control helper and the installed OpenAI app. Every grant
carries the code requirement of the exact signed bundle, so it follows the
publisher across runtime updates and admits nothing else.

It also installs the shared, root-owned consent resolver the runtime uses to
answer macOS capture and automation prompts, and gives the runtime's signed
Node the Accessibility grant that resolver runs under.

Runs once inside the original enrolled VM, beside managed-permissions.py, whose
reviewed grant writer and signing checks it reuses unchanged.
"""
import base64
import importlib.util
import json
import os
import re
import stat
import subprocess
import sys
import tempfile
from pathlib import Path

PUBLISHER_TEAM_ID = "JXF6MR68Q8"
APP_BUNDLE_ID = "ai.aglit.desktop"
HELPER_BUNDLE_ID = "ai.aglit.screen-control"
RENDERER_HELPER_BUNDLE_ID = "ai.aglit.desktop.helper.Renderer"


def main():
    if sys.argv[1:] or os.getuid() != os.geteuid() or os.getuid() == 0:
        raise RuntimeError("Customer CLI guest permission bootstrap takes no arguments")
    specification = importlib.util.spec_from_file_location(
        "customer_managed_permissions", Path(__file__).with_name("managed-permissions.py"))
    shared = importlib.util.module_from_spec(specification)
    specification.loader.exec_module(shared)
    if not re.fullmatch(r"VirtualMac[0-9,]+", shared.customer_native_hardware_model()):
        raise RuntimeError("Customer permission bootstrap requires the original VM")
    uid = os.getuid()
    root = Path.home() / "Library/Application Support/Aglit Customer Guest"
    profile = root / "profile"
    owner_file = profile / "native-local-owner.json"
    for item in (profile, owner_file):
        info = item.lstat()
        if (stat.S_ISLNK(info.st_mode) or info.st_uid != uid
                or info.st_mode & 0o077 or item.resolve() != item):
            raise RuntimeError("Private native customer enrollment required")
    owner_bytes = owner_file.read_bytes()
    if len(owner_bytes) > 4096 or owner_file.stat().st_nlink != 1:
        raise RuntimeError("Bounded original customer enrollment required")
    owner = json.loads(owner_bytes)
    if (not isinstance(owner, dict) or owner.get("kind") != "customer-local-guest-owner-v1"
            or owner.get("guestUid") != uid or not isinstance(owner.get("vmId"), str)
            or not re.fullmatch(r"aglit-[a-f0-9-]{36}", owner["vmId"])):
        raise RuntimeError("Original customer VM enrollment required")
    if (root / "Aglit AI.app").exists():
        raise RuntimeError("Packaged customer guest uses its own permission bootstrap")
    info = root.lstat()
    if (not stat.S_ISDIR(info.st_mode) or info.st_uid != uid or info.st_mode & 0o022 or root.resolve() != root):
        raise RuntimeError("Original installed CLI runtime required")
    # The CLI's own installation record names the current runtime, wherever an update put it.
    app = shared.customer_cli_runtime_app()
    if app is None:
        raise RuntimeError("Original installed CLI runtime required")
    helper = app / "Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/bin/screen-capture-helper.app"
    clients = []
    for bundle, identifier in ((app, APP_BUNDLE_ID), (helper, HELPER_BUNDLE_ID),
                               (shared.find_renderer_helper(app), RENDERER_HELPER_BUNDLE_ID)):
        if not bundle.is_dir() or bundle.resolve() != bundle:
            raise RuntimeError("Canonical CLI runtime bundle required")
        shared.run(["/usr/bin/codesign", "--verify", "--strict", "-R",
                    '=identifier "' + identifier + '" and anchor apple generic and certificate leaf[subject.OU] = "'
                    + PUBLISHER_TEAM_ID + '"', str(bundle)], timeout=None)
        _, requirement = shared.signing_details(bundle, identifier, PUBLISHER_TEAM_ID)
        clients.append((identifier, requirement))
    # The runtime starts the consent resolver beneath its own signed Node; TCC
    # attributes the resolver's Accessibility use to that launcher.
    node = app / "Contents/Resources/app.asar.unpacked/dist-electron/runtime/node"
    before = node.lstat()
    if (not stat.S_ISREG(before.st_mode) or before.st_uid != uid or before.st_nlink != 1
            or before.st_mode & 0o022 or node.resolve() != node):
        raise RuntimeError("Original installed CLI runtime launcher required")
    shared.run(["/usr/bin/codesign", "--verify", "--strict", "-R",
                '=anchor apple generic and certificate leaf[subject.OU] = "' + PUBLISHER_TEAM_ID + '"', str(node)])
    details = shared.run(["/usr/bin/codesign", "-dr", "-", str(node)])
    designated = next(line.split("designated => ", 1)[1]
                      for line in (details.stdout + details.stderr).splitlines() if "designated => " in line)
    with tempfile.NamedTemporaryFile() as blob:
        shared.run(["/usr/bin/csreq", "-r=" + designated, "-b", blob.name])
        node_requirement = Path(blob.name).read_bytes()
    stamp = lambda item: (item.st_dev, item.st_ino, item.st_uid, item.st_mode, item.st_nlink,
                          item.st_size, item.st_mtime_ns, item.st_ctime_ns)
    if not node_requirement or stamp(node.lstat()) != stamp(before):
        raise RuntimeError("CLI runtime launcher changed during admission")
    shared.ensure_guest_keepawake()
    # Guest power policy is scoped to the verified VM, as in the packaged bootstrap.
    shared.run(["sudo", "-n", "/usr/bin/pmset", "-a", "sleep", "0", "disksleep", "0", "displaysleep", "0",
                "powernap", "0", "standby", "0", "autopoweroff", "0", "hibernatemode", "0"])
    shared.run(["/usr/bin/defaults", "-currentHost", "write", "com.apple.screensaver", "idleTime", "-int", "0"])
    grants = [(service, client, requirement)
              for service in (*shared.CAPTURE_SERVICES, *shared.INPUT_CONTROL_SERVICES)
              for client, requirement in clients]
    grants.append(("kTCCServiceAccessibility", str(node), node_requirement))
    grants += shared.native_codex_grants(required=True)
    if owner_file.read_bytes() != owner_bytes:
        raise RuntimeError("Customer enrollment changed before permission bootstrap")
    system = shared.grant_system_permissions(Path("/Library/Application Support/com.apple.TCC/TCC.db"), grants)
    if system["changed"]:
        subprocess.run(["sudo", "-n", "/usr/bin/pkill", "-TERM", "-x", "tccd"],
                       capture_output=True, check=False, timeout=10)
        shared.reload_user_tccd()
    helper_refresh = shared.refresh_native_codex_helpers(system.get("nativeGrantEpoch", 0))
    installed = shared.install_native_capture_consent_helper(
        base64.b64encode(shared.customer_capture_permission_source()).decode("ascii"))
    if owner_file.read_bytes() != owner_bytes:
        raise RuntimeError("Customer enrollment changed during permission bootstrap")
    print(json.dumps({"success": True, "mode": "customer-cli-guest-bootstrap", "grants": len(grants),
                      "changed": bool(system["changed"]), "nativeConsentHelper": installed,
                      "nativeHelperRefresh": helper_refresh}))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        # Native errors and owner data never leave this helper through diagnostics.
        print(json.dumps({"kind": "aglit-customer-cli-permissions-failed-v1"}), file=sys.stderr)
        sys.exit(1)
