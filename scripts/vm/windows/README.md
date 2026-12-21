# Windows VM Test Harness

These scripts mirror the `scripts/vm/linux` workflow and let us spin up a
repeatable Windows 11 VM for desktop/e2e validation. The VM is based on
Microsoft's official Windows Dev Environment image, so it initially includes the
`WindowsDeveloper` user (`Passw0rd!`). For Aglit VM demos, standardize credentials
to the `Aglit VM` user with the team's guest password and use `scripts/vm/windows/set-vm-login.ps1` to
create/update that local account (set `AGLIT_WINDOWS_GUEST_PASSWORD` first; the
password is kept in Apple Passwords / Keychain on Agle, not in this repo). Once booted you can install the latest
Aglit AI Windows build, launch the desktop app, and run the “example phrases”
smoke tests from inside the guest.

---

## Prerequisites

- macOS or Linux host with at least 220 GB of free disk and 8 GB of spare RAM
- [QEMU](https://www.qemu.org/) 8.2+ (`brew install qemu` on macOS)
- `curl`, `unzip`, and `qemu-img`
- UEFI firmware binaries (`edk2-x86_64-code.fd` / `edk2-x86_64-vars.fd` shipped
  with QEMU). Override `OVMF_CODE_PATH` / `OVMF_VARS_PATH` if they live
  elsewhere.
- [PowerShell](https://github.com/PowerShell/PowerShell) (`brew install powershell`)
  for automated WinRM provisioning from the host.

> **Apple Silicon hosts:** `qemu-system-x86_64` runs under TCG emulation, so
> expect the VM boot/install process to be slower. The scripts still work; they
> just won’t benefit from HVF hardware acceleration.

---

## 1. Prepare the base disk

```bash
cd scripts/vm/windows
bash create-image.sh
```

The script:

1. Downloads the latest Windows Dev Environment (Hyper-V) archive from
   `https://aka.ms/windev_VM_hyperv` (override with `WINDEV_DOWNLOAD_URL`),
2. Unpacks the `.vhdx` image,
3. Converts it to `aglit-windows.qcow2`, and
4. Resizes the disk to 200 GB.

Artifacts are written to `scripts/vm/windows/artifacts/`. Set `ARTIFACT_DIR` to
relocate them.

---

## 2. Boot the VM

```bash
cd scripts/vm/windows
bash run-vm.sh
```

Environment variables you can override:

| Variable | Default | Description |
| --- | --- | --- |
| `DISK_PATH` | `artifacts/aglit-windows.qcow2` | Windows QCOW2 image |
| `MEMORY_MB` | `12288` | RAM assigned to the VM |
| `SMP` | `4` | vCPU count |
| `RDP_PORT` | `3390` | Host port forwarded to guest RDP (3389) |
| `WINRM_PORT` | `55985` | Host port forwarded to guest WinRM (5985) |
| `HOST_SHARE_DIR` | repo root | Directory exposed via QEMU SMB (`\\10.0.2.4\qemu`) |

The runner attaches:

- UEFI firmware (OVMF) for Windows Secure Boot support
- A USB tablet for predictable mouse input
- An audio device and QXL GPU (sufficient for UI testing)
- Network forwarding for RDP/WinRM plus an SMB share pointing to the repo

Once the VM reaches the login screen, connect with Microsoft Remote Desktop
(host `localhost:3390`, user `Aglit VM`, password from `AGLIT_WINDOWS_GUEST_PASSWORD`) and
grant Screen Recording permissions to capture output.

---

## 3. Provision the guest + run smoke tests

Inside the Windows session open PowerShell (Run as Administrator) and execute:

```powershell
Set-ExecutionPolicy -ExecutionPolicy Bypass -Scope Process -Force
cd C:\Users\WindowsDeveloper\Desktop
pwsh -File \\10.0.2.4\qemu\scripts\vm\windows\provision.ps1 `
  -InstallPrereqs `
  -SyncRepo `
  -InstallBuildTools `
  -WorkingDir 'C:\workspace\aglit-ai'
```

What the script can do:

1. **Install prerequisites** (`-InstallPrereqs`):
   - Git, Node.js LTS, Python 3.12, `pnpm`, and optional Visual Studio 2022
     Build Tools (required for `node-pty`, `better-sqlite3`, etc.).
2. **Sync the repo** (`-SyncRepo`):
   - Mounts the `\\10.0.2.4\qemu` SMB share, copies the repo into
     `C:\workspace\aglit-ai`, and restores dependencies with `pnpm install`.
You can opt into any subset of the switches, e.g. run the script once with
`-InstallPrereqs -InstallBuildTools`, then re-run with `-SyncRepo` when the host repo changes.

---

## Manual checklist for each test run

1. **Build/copy the latest Windows artifact** into the repo or the shared folder.
2. **Boot the VM** via `run-vm.sh`.
3. **Log in** (`Aglit VM` with the guest password), confirm screen recording is
   allowed, and launch `Aglit AI` installer or copy the latest build from the share.
4. **Start the Aglit backend** (`pnpm dev` or the packaged exe).
5. **Verify the changed flow in Staging** on the running Windows guest.
6. **Collect screenshots/logs** from `C:\workspace\aglit-ai\logs` (or wherever the
   desktop app stores artifacts) for CI evidence.

This mirrors the Linux helper scripts and finally gives us a reproducible way to
validate Windows builds on the original authorized native Pipeline.

---

## 4. Automated installer smoke test

To mimic the Linux `test-linux-app.sh` flow, export the path to the packaged
Windows installer (must reside inside this repo so it is reachable via the SMB
share) and run:

```bash
AGLIT_WINDOWS_INSTALLER_PATH=release/AglitAISetup.exe scripts/vm/windows/test-windows-app.sh
```

What the script does:

1. Ensures the Windows QCOW2 disk exists (runs `create-image.sh` if missing).
2. Boots the VM headlessly via `run-vm.sh -display none`.
3. Waits for WinRM to become available.
4. Uses PowerShell remoting to call `provision.ps1 -RunInstallerSmoke`, which:
   - Copies the installer from `\\10.0.2.4\qemu\...` into `C:\Users\WindowsDeveloper\Downloads`
   - Runs the installer silently (default `/S` args)
   - Verifies the installed app exists and executes `<App>.exe --version`
5. Issues a `Stop-Computer -Force` inside the guest and waits for QEMU to exit.

### Environment knobs

| Variable | Purpose |
| --- | --- |
| `AGLIT_WINDOWS_INSTALLER_PATH` *(required)* | Path (within the repo) to the packaged installer `.exe` |
| `AGLIT_WINDOWS_INSTALLER_ARGS` | Override installer arguments (default `/S`) |
| `AGLIT_WINDOWS_INSTALL_DIR` | Where the app lands (default `C:\Users\WindowsDeveloper\AppData\Local\Programs\Aglit AI`) |
| `AGLIT_WINDOWS_APP_EXE` | Executable filename inside the install dir (default `Aglit AI.exe`) |
| `AGLIT_WINDOWS_SMOKE_ARGS` | Arguments passed to the executable (default `--version`) |
| `AGLIT_WINDOWS_INSTALLER_DEST` | Destination path inside the VM for the copied installer |
| `AGLIT_WINDOWS_GUEST_PASSWORD` *(required by `set-vm-login.ps1` and `scripts/deploy/restart-managed-windows-guest-app.ps1`)* | Guest password for the `Aglit VM` and managed guest users. No default; the scripts stop with an error when it is unset. The value lives in Apple Passwords / Keychain on Agle and is never committed |
| `AGLIT_WINDOWS_SMB_USERNAME` / `AGLIT_WINDOWS_SMB_PASSWORD` | Credentials for the QEMU SMB share if your environment requires them |

Adjust these when you need to test alternative install locations, pass extra
flags (e.g., `/S /currentuser`), or authenticate to a custom SMB configuration.

### VM login bootstrap

If the source image still only has `WindowsDeveloper`, run this once from the host
to create/update the demo login:

```powershell
pwsh -File .\scripts\vm\windows\set-vm-login.ps1
```
