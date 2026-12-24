#!/usr/bin/env python3
"""Run a local Debian VM with the repository's Linux desktop controls."""
import argparse
import fcntl
import json
import os
import shutil
import socket
from pathlib import Path
import re
import shlex
import subprocess as sp
import sys
import tempfile
import time
import uuid

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
ROOT = Path.home() / ".aglit-ai/linux-preview"
BASE = ROOT / "desktop.qcow2"
ARCH = "arm64"
QEMU = "qemu-system-aarch64"
SERIAL = "ttyAMA0"
DRIVER = REPO / "packages/desktop-app/api/src/services/tool/first-party-providers/desktop/platforms/linux/LinuxDesktopAutomation.ts"
READY = 'export DISPLAY=:0; wmctrl -m | grep -qi xfwm && xset q >/dev/null'


def create(vm, identity, label):
    (vm / "name").write_text(label)
    (vm / "id").write_text(identity)
    sp.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", identity, "-f", vm / "key"], check=True)
    seed = vm / "seed"
    seed.mkdir()
    (seed / "meta-data").write_text(f"instance-id: {identity}\nlocal-hostname: aglit-{identity[:8]}\n")
    key = (vm / "key.pub").read_text().strip()
    (seed / "user-data").write_text(f"""#cloud-config
users:
  - name: aglit
    lock_passwd: true
    sudo: "ALL=(root) NOPASSWD: /usr/bin/systemctl poweroff --no-block"
    ssh_authorized_keys:
      - {key}
ssh_pwauth: false
ssh_deletekeys: true
ssh_genkeytypes: [ed25519]
runcmd:
  - [sh, -c, 'echo AGLIT_HOST_KEY $(cat /etc/ssh/ssh_host_ed25519_key.pub) >/dev/{SERIAL}']
  - [systemctl, restart, ssh]
""")
    sp.run(["hdiutil", "makehybrid", "-iso", "-joliet", "-default-volume-name", "cidata",
            "-o", vm / "seed.iso", seed], stdout=sys.stderr, check=True)
    sp.run(["qemu-img", "create", "-q", "-f", "qcow2", "-F", "qcow2", "-b", BASE,
            vm / "aglit-linux.qcow2"], check=True)


def running(vm):
    pid = vm / "pid"
    if not pid.exists():
        return False
    value = pid.read_text().strip()
    if not value.isdigit():
        return False
    cmd = sp.run(["ps", "-ww", "-p", value, "-o", "command="], text=True, capture_output=True).stdout
    return QEMU in cmd and f"file={vm}/aglit-linux.qcow2," in cmd


def remember_host(vm):
    # Trust only the key printed on this guest's private serial console.
    hosts = vm / "known_hosts"
    log = vm / "console.log"
    if not hosts.exists() and log.exists():
        match = re.search(rb"AGLIT_HOST_KEY (ssh-ed25519 [a-zA-Z0-9+/=]{68}) ", log.read_bytes())
        if match:
            hosts.write_bytes(b"aglit-preview " + match[1] + b"\n")


def connect(vm, *command, tty=False, **kwargs):
    remember_host(vm)
    port = re.search(r"^SSH_PORT=(\d+)$", (vm / "vm-info.env").read_text(), re.M)[1]
    return sp.run(["ssh", "-F", "/dev/null", *(["-t"] if tty else []), "-i", vm / "key", "-p", port,
                   "-o", "IdentitiesOnly=yes", "-o", "BatchMode=yes", "-o", "ConnectTimeout=3",
                   "-o", "StrictHostKeyChecking=yes", "-o", "HostKeyAlias=aglit-preview",
                   "-o", f"UserKnownHostsFile={vm / 'known_hosts'}", "-l", "aglit", "--", "127.0.0.1",
                   *command], **kwargs)


def qemu(vm, display, log, build=False):
    firmware = next((Path(prefix) / "share/qemu/edk2-aarch64-code.fd"
                     for prefix in ["/opt/homebrew", "/usr/local"]
                     if (Path(prefix) / "share/qemu/edk2-aarch64-code.fd").is_file()), None)
    if (ARCH == "arm64" and not firmware) or not shutil.which(QEMU) or not shutil.which("qemu-img"):
        sys.exit("Install QEMU with brew install qemu before starting a Linux VM.")
    machine = (["-machine", "q35,accel=tcg", "-cpu", "Nehalem", "-vga", "virtio"]
               if ARCH == "x64" else
               ["-machine", "virt,accel=hvf,highmem=on,gic-version=3", "-cpu", "host", "-bios", firmware, "-device", "virtio-gpu"])
    args = [QEMU, *machine, "-m", "2048", "-smp", "2",
            "-drive", f"if=virtio,file={vm}/aglit-linux.qcow2,format=qcow2",
            "-drive", f"if=virtio,file={vm}/seed.iso,format=raw",
            "-device", "virtio-rng-pci", "-monitor", "none", "-serial", f"file:{log}",
            "-display", "default" if display else "none"]
    if build:
        return args + ["-nic", "user", "-no-reboot"]
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    (vm / "vm-info.env").write_text(f"SSH_PORT={port}\nVNC_PORT=\n")
    return args + ["-nic", f"user,hostfwd=tcp:127.0.0.1:{port}-:22", "-pidfile", vm / "pid",
                   "-uuid", (vm / "id").read_text(), "-device", "virtio-keyboard-pci",
                   "-device", "virtio-tablet-pci"]


def build_image():
    print("Preparing Debian 13 and XFCE. The first build takes several minutes.", file=sys.stderr)
    sp.run(["/bin/bash", HERE / "linux-build.sh", ARCH], stdout=sys.stderr, check=True)


def start(vm, window, identity, label, background=False):
    if not shutil.which(QEMU) or not shutil.which("qemu-img"):
        sys.exit("Install QEMU with brew install qemu before starting a Linux VM.")
    if not BASE.exists():
        build_image()
    started = time.monotonic()
    if not vm.exists():
        with tempfile.TemporaryDirectory(dir=ROOT) as stage:
            pending = Path(stage) / "new"
            pending.mkdir()
            create(pending, identity, label)
            pending.rename(vm)
    log = vm / "console.log"
    hosts = vm / "known_hosts"
    if not running(vm):
        remember_host(vm)
        log.write_text("")
        args = qemu(vm, window, log)
        env = dict(PATH=os.environ["PATH"], HOME=str(Path.home()))
        if window and not background:
            os.execvpe(args[0], args, env)
        print("Starting Linux and waiting for SSH and XFCE…", file=sys.stderr)
        if window:
            with (vm / "qemu.log").open("w") as output:
                child = sp.Popen(args, env=env, start_new_session=True, stdin=sp.DEVNULL,
                                 stdout=output, stderr=output)
            for _ in range(150):
                if running(vm):
                    break
                if child.poll() is not None:
                    sys.exit(f"QEMU exited. See {vm / 'qemu.log'}")
                time.sleep(0.1)
        else:
            sp.run([*args, "-daemonize"], env=env, check=True, timeout=30)
    elif window and not background:
        sys.exit("Stop the running preview before opening it in a native window.")
    deadline = time.monotonic() + (900 if ARCH == "x64" else 240)
    while time.monotonic() < deadline:
        if not running(vm):
            sys.exit(f"VM exited. See {log}")
        remember_host(vm)
        try:
            ready = hosts.exists() and connect(vm, READY, capture_output=True, timeout=10).returncode == 0
        except sp.TimeoutExpired:
            ready = False
        if ready:
            print(f"XFCE and SSH ready in {time.monotonic() - started:.1f}s", file=sys.stderr)
            return
        time.sleep(1)
    sys.exit(f"Desktop is not ready. See {log}")


def private(path):
    if path.is_symlink() or path.exists() and (path.stat().st_uid != os.getuid() or path.stat().st_mode & 0o077):
        sys.exit(f"Private directory required: {path}")


def describe(vm):
    private(vm)
    name = (vm / "name").read_text()
    if not name.isprintable() or not 1 <= len(name) <= 100 or (vm / "id").read_text() != vm.name:
        sys.exit("Invalid Linux VM record.")
    return dict(id=vm.name, name=name, os="linux", state=dict(status="running" if running(vm) else "stopped"))


def select_vm(options):
    directory = ROOT / ("profile-" + options.profile)
    private(directory)
    directory.mkdir(exist_ok=True)
    if options.id:
        target = directory / options.id
        if not re.fullmatch(r"[a-f0-9-]{36}", options.id) or not target.is_dir():
            sys.exit("Linux VM not found. Run aglit vm list --os linux.")
        describe(target)
        return target
    entries = [describe(vm) for vm in sorted(directory.iterdir()) if vm.is_dir()]
    if options.action == "list":
        print(json.dumps(dict(computers=entries)))
        sys.exit(0)
    if options.label:
        entries = [entry for entry in entries if entry["name"].casefold() == options.label.casefold()]
    if len(entries) > 1:
        sys.exit("Choose a Linux VM by ID from aglit vm list --os linux.")
    if entries:
        return directory / entries[0]["id"]
    if options.action != "init":
        sys.exit("Linux VM not found. Run aglit vm list --os linux.")
    return directory / str(uuid.uuid4())


def main():
    global ROOT, BASE, ARCH, QEMU, SERIAL
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--arch", choices=["arm64", "x64"], default="arm64")
    parser.add_argument("--name", default="default")
    parser.add_argument("--profile")
    parser.add_argument("--label")
    parser.add_argument("--id")
    parser.add_argument("--tty", action="store_true")
    parser.add_argument("action", choices=["build", "build-guest", "init", "list", "start", "window", "view", "status", "ssh", "desktop", "screenshot", "stop"])
    parser.add_argument("args", nargs=argparse.REMAINDER)
    options = parser.parse_args()
    if options.arch == "x64":
        if options.profile:
            parser.error("x64 is available only for local previews")
        ARCH, QEMU, SERIAL = "x64", "qemu-system-x86_64", "ttyS0"
        ROOT = ROOT.with_name("linux-preview-x64")
        BASE = ROOT / "desktop.qcow2"
    if sys.platform != "darwin" or os.uname().machine != "arm64":
        sys.exit("The Linux preview requires an Apple silicon Mac.")
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,30}", options.name):
        parser.error("Use a short lowercase name")
    if options.profile and not re.fullmatch(r"[0-9a-f]{32}", options.profile):
        parser.error("Invalid profile")
    if options.label is not None and (not options.label.isprintable() or not options.label.strip() or len(options.label) > 100):
        parser.error("Use 1–100 printable characters for the VM name.")
    os.environ["PATH"] = "/opt/homebrew/bin:/usr/local/bin:" + os.environ["PATH"]
    os.umask(0o077)
    ROOT.mkdir(parents=True, exist_ok=True)
    private(ROOT)
    action = options.action
    if action == "build-guest":
        args = qemu(Path(options.args[0]), False, ROOT / "build.log", build=True)
        sp.run(args, check=True, timeout=7200 if ARCH == "x64" else 1800)
        return
    if action in ("init", "start", "window", "build", "stop"):
        lock = (ROOT / "lifecycle.lock").open("a")
        fcntl.flock(lock, fcntl.LOCK_EX)
    vm = select_vm(options) if options.profile else ROOT / ("vm-" + options.name)
    private(vm)
    if action == "build":
        build_image()
    elif action in ("init", "start", "window"):
        identity = vm.name if options.profile else str(uuid.uuid4())
        start(vm, action == "window" or bool(options.profile), identity, options.label or "Linux", bool(options.profile))
    elif action == "status":
        if not options.profile:
            print("running" if running(vm) else "stopped" if vm.exists() else "not created")
    elif not running(vm):
        if action != "stop":
            sys.exit("Start the Linux VM first.")
    elif action == "view":
        pid = int((vm / "pid").read_text())
        sp.run(["osascript", "-l", "JavaScript", "-e", "ObjC.import('AppKit');"
                f"const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier({pid});"
                "if (!app.activateWithOptions(3)) throw Error('Unable to activate the VM window')"],
               check=True, stdout=sp.DEVNULL)
    elif action == "stop":
        connect(vm, "sudo -n /usr/bin/systemctl poweroff --no-block", timeout=10)
        for _ in range(180 if ARCH == "x64" else 45):
            if not running(vm):
                break
            time.sleep(1)
        else:
            sys.exit("Shutdown not confirmed.")
    elif action == "ssh":
        sys.exit(connect(vm, *options.args, tty=options.tty).returncode)
    elif action == "screenshot":
        if sys.stdout.isatty():
            parser.error("Redirect screenshot output to a PNG file")
        connect(vm, "DISPLAY=:0 import -window root png:-", check=True, timeout=15)
    elif action == "desktop":
        driver = sp.check_output([REPO / "node_modules/.bin/esbuild", DRIVER, "--platform=node", "--format=cjs"])
        script = driver + b"\n" + (REPO / "scripts/vm/linux/desktop.cjs").read_bytes()
        connect(vm, "DISPLAY=:0 node - " + shlex.join(options.args), input=script, check=True, timeout=20)

    if options.profile and action in ("init", "start", "stop", "status", "view"):
        result = describe(vm)
        state = result.pop("state")["status"]
        result["state" if action == "status" else "status"] = state
        print(json.dumps(result))


if __name__ == "__main__":
    try:
        main()
    except (OSError, sp.SubprocessError) as error:
        sys.exit(str(error))
