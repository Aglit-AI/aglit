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

## 3. Push the Linux build and run a managed smoke check

Set `AGLIT_LINUX_APP_PATH` to the packaged Linux AppImage you want to validate,
then run:

```
AGLIT_LINUX_APP_PATH=release/Aglit.AI-0.4.376.AppImage scripts/vm/linux/run-e2e-smoke.sh
```

The script copies the build into the VM, configures the managed Linux runtime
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

For a managed demo-device check, also pass the seeded identity:

```
AGLIT_LINUX_APP_PATH=release/Aglit.AI-0.4.376.AppImage \
AGLIT_MANAGED_DEVICE_ID=17c125cde5b5f413 \
AGLIT_MANAGED_DEVICE_NAME="Demo Linux" \
AGLIT_MANAGED_PRIVATE_KEY_PATH="packages/managed-devices/secrets/identities/17c125cde5b5f413/app-rsa-key.pem" \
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
