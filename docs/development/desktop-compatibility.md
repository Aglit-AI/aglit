# Controlling older computers

Install on the computer being controlled. The Console can run on a different
device. After installation the commands are the same on every target.

| Command | Purpose |
| --- | --- |
| `aglit` | Start setup, sign in and approve remote control locally |
| `aglit status` | Check installation and whether the service is running |
| `aglit console` | Open the Console |
| `aglit update` | Update using the installed channel |

## Availability

| Target | Installer | Evidence and remaining work |
| --- | --- | --- |
| Windows 10 or later, x64 | PowerShell | Published x64 runtime. The bootstrap can read npm runtime files without system tar. Check on an older Windows 10 build with a standard user account. |
| macOS 14 or later, Apple silicon | Terminal | Published ARM64 runtime. A translated Terminal should still select ARM64. |
| macOS 14 or later, Intel target | Terminal preview | x64 Node, Electron in Node mode, CLI help and status, and cloudflared ran under Rosetta. Desktop and native control still need qualification on Intel hardware. |
| Linux x64 and ARM64 | Terminal preview | See [Linux support](linux-support.md) for the Debian ARM64 X11 preview and remaining limits. |

The shell installer accepts macOS 12 and later for CLI setup. The native
screen-control helper declares macOS 14 as its minimum, so successful CLI
startup on Monterey or Ventura does not establish remote control support.

PowerShell uses `irm -UseBasicParsing https://aglit.ai/install.ps1 | iex`.
Terminal uses `curl -fsSL https://aglit.ai/install.sh | sh`. Preview targets
need published packages before these public commands can install them.

## Before adding a platform to the download page

- Build with target-native dependencies. For Intel, check the Electron helpers,
  screen and input helpers, SQLite, WebRTC, PTY, Sharp, provider binaries and
  tunnel inside the final signed app. The default Mac release remains ARM64.
- The manual production gates for `darwin-x64`, `linux-x64` and `linux-arm64`
  publish the corresponding CLI on Brian only after a native producer has
  published the matching inspected Desktop runtime. They check the source,
  CPU, descriptor and every archive part. They leave the shared tag unchanged.
  A local archive or a Staging build cannot satisfy a production gate.
- Native production admission and vendor provenance still cover only Apple
  silicon and Windows x64. Keep the new gates closed until the original
  runner has completed native packaging, inspection and registry readback.
- On a clean target run the installer, approve control and grant OS permissions.
  From another computer check live video, click, typing and scrolling. Reboot,
  reconnect, then update and verify the same device and profile reconnect.
  Record the OS build, CPU, CLI and Desktop versions with the result.
