# Aglit Setup (download launcher)

"Download for Mac / Windows" on aglit.ai and `/download` serves these files for
people who don't use a terminal. They are **not a second installer**: each one
opens the system terminal as the signed-in user and runs the exact command the
site shows next to the button (`packages/web-app/src/installerCommands.json`,
read by `installerCommand()` in `publicWebEnvironment.ts`). Setup, sign-in and
updates stay in `install.sh` / `install.ps1` and `aglit init`.

| File | What it does |
| --- | --- |
| `Aglit-Setup.dmg` / `Aglit-Setup-Staging.dmg` | Notarized DMG with `Aglit Setup.app` (Apple silicon, macOS 12+). No UI of its own: it writes a self-deleting `.command` file to `~/Library/Caches/ai.aglit.setup`, opens it with Terminal through Launch Services (so macOS asks for no Automation permission) and quits. The window ends in your login shell, so an unfinished setup can be resumed there. |
| `Aglit-Setup.exe` / `Aglit-Setup-Staging.exe` | Signed (Azure Artifact Signing) .NET Framework program, `asInvoker`. No UI of its own: it starts `powershell.exe -NoExit -Command <install command>` and exits. An elevated start gets the installer's own "use a regular window" message. |

The command is baked in at build time (Info.plist / a generated C# constant) and
covered by the signature. Staging variants run the Staging command.

## Build

The registered Pipeline (`.aglit/pipelines.yaml`) builds both platforms when
this folder or `installerCommands.json` changes:

- Mac on Brian: `node scripts/build-mac.cjs` (Desktop Developer ID context from
  `scripts/deploy/macos-signing-keychain.cjs`, Desktop notary credential, then
  `stapler` and `spctl` checks).
- Windows on Eglit: `node scripts/build-windows.cjs` (`csc.exe` from Windows,
  signing selection from that runner's Windows Desktop native input).

Each writes `dist/` with the files and a `*-manifest.json` (command, size, SHA-256).
The website serves the published copies from `packages/web-app/public/downloads/`.

## Checking a build by hand

Mac: copy a DMG to a test Mac's Downloads with a quarantine flag, open it and
double-click Aglit Setup. Expect macOS's "downloaded from the Internet" prompt
naming the disk image, then Terminal at the installer's first question. Windows: copy the exe to Downloads with a `Zone.Identifier`
stream (ZoneId=3), run it as the regular user and expect PowerShell (not
Administrator) running the installer.
