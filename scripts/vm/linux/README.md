# Fast Linux preview on Apple silicon

From the monorepo root, use `scripts/vm/linux/preview.py` with QEMU, Python 3.9+
and the repository's installed esbuild. This is a local development preview.
It is independent of the Desktop catalog, account enrollment and Remote Control.

For an interactive desktop, double-click [Open Aglit Linux.command](Open%20Aglit%20Linux.command)
in Finder. The first run builds the image if absent. Shut down from XFCE or use
`./preview.py stop` in a second terminal before closing the launcher.

```sh
cd scripts/vm/linux
./preview.py build              # one-time Debian download and XFCE installation
./preview.py start              # creates or resumes the default headless guest
./preview.py ssh 'uname -a'
./preview.py desktop displays
./preview.py desktop windows
./preview.py screenshot > /tmp/aglit-linux.png
./preview.py stop
./preview.py window             # start the stopped guest in a native window
```

Use `--name NAME` before the action for an independent persistent guest. A second
`start` on a running VM checks for a responsive X11 desktop over authenticated SSH.
Use `desktop click X Y`, `desktop type TEXT` and `desktop key Return` for input.
The preview compiles Aglit's Linux desktop driver locally, then runs it over SSH
inside the guest. No VNC listener or shared host folder is required.

The default guest is ARM64 with hardware acceleration. For an x86-64 desktop,
use `--arch x64` before every action, for example
`./preview.py --arch x64 --name old-pc start` followed by
`./preview.py --arch x64 --name old-pc desktop displays` and
`./preview.py --arch x64 --name old-pc stop`. QEMU emulates a Nehalem CPU
on Apple silicon. Allow extra time for software emulation, especially when
installing XFCE. This preview uses a separate pinned Debian amd64 image,
backing files, logs and guests under `~/.aglit-ai/linux-preview-x64/`.
A successful preview checks the X11 driver only. It does not establish
that a signed or published Desktop runtime exists.

Each VM has two virtual CPUs, 2 GiB RAM, a sparse 12 GiB disk, and a private
SSH key. The builder checks the Debian cloud image against its pinned SHA-512
digest and installs packages from Debian mirrors. New guests only write changed
blocks. Preserve both backing files under `~/.aglit-ai/linux-preview/` while
any VM exists. The builder needs network access. See `build.log` in that directory
for image progress and `vm-NAME/console.log` for guest boot logs.

# Linux VM Smoke Test Harness

These helper scripts provision a lightweight Ubuntu desktop VM via QEMU so we can
install the packaged Aglit AI desktop build and run very basic end‑to‑end checks
inside a consistent environment. The VM uses an Ubuntu cloud image, cloud-init,
and standard SSH networking so it can run headlessly but still surface logs.

## Requirements

Install the tooling via Homebrew (or your package manager of choice):

```bash
brew install qemu cloud-image-utils
```

You also need an SSH key that the VM can trust (defaults to
`~/.ssh/id_rsa.pub`). Set `SSH_PUBLIC_KEY_FILE` if you want to use a different
key file.

## 1. Build the base image

```
scripts/vm/linux/create-image.sh
```

This downloads the Ubuntu cloud image, creates a writable `aglit-linux.qcow2`
disk (200 GB by default), renders cloud-init with your SSH key, and produces the
seed ISO used to configure the VM on first boot. Artifacts land under
`scripts/vm/linux/artifacts/`.

## 2. Boot the VM

```
scripts/vm/linux/run-vm.sh
```

By default the VM maps SSH to `localhost:2222` and VNC to `localhost:5905`. If
your environment blocks those listeners (e.g., CI sandboxes), set the env vars
to empty strings to disable the forwards:

```
SSH_PORT= VNC_PORT= scripts/vm/linux/run-vm.sh
```

Other knobs are `MEMORY_MB` and `SMP` for RAM/CPU. `MEMORY_MB` defaults to `12288` for managed demo parity.

The default network mode is QEMU user-mode NAT. Keep that default for isolated
Linux demo devices. If WebRTC needs relay traversal, pass TURN/ICE settings to
the app with `AGLIT_LINUX_APP_ENV_FILE` rather than switching the guest onto a
broader host/LAN network.

## 3. Push the Linux build and run a smoke check

Set `AGLIT_LINUX_APP_PATH` to the packaged Linux AppImage you want to validate,
then run:

```
AGLIT_LINUX_APP_PATH=release/Aglit.AI-0.4.376.AppImage scripts/vm/linux/run-e2e-smoke.sh
```

The script copies the build into the VM, configures the Linux runtime
profile, launches the app under the guest desktop session, and waits for both
the local desktop API health endpoint and the remote-access health endpoint.
If the runtime needs private launch-time settings such as managed WebRTC ICE
servers, put shell-style exports in a local file and pass it without committing
the file:

```
AGLIT_LINUX_APP_ENV_FILE=/path/to/linux-managed-env.sh \
AGLIT_LINUX_APP_PATH=release/Aglit.AI-0.4.376.AppImage \
scripts/vm/linux/run-e2e-smoke.sh
```

## 4. Fully automated helper

To build the image (if needed), boot the VM with automatically selected ports,
copy your AppImage, run the smoke test, and tear down the VM in one command:

```
AGLIT_LINUX_APP_PATH=/path/to/Aglit.AI.AppImage scripts/vm/linux/test-linux-app.sh
```

This wrapper launches `run-vm.sh` in the background, waits for SSH to come up,
executes the smoke script, and then shuts the VM down.

## Notes

- These scripts assume QEMU is available locally. Running them on Apple Silicon
  works, but x86 guests will use TCG if HVF/KVM acceleration isn’t available,
  so expect slower boots. Adjust `UBUNTU_ARCH`/`QEMU_BIN` if you prefer an
  `aarch64` guest.
- Linux release artifacts must be built on Linux. The desktop packager refuses
  Linux packaging from macOS/Windows by default because native dependencies
  such as Sharp, cloudflared, better-sqlite3, and Node must match the target OS.
