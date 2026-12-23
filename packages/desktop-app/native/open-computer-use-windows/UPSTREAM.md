# Open Computer Use for Windows (Aglit fork)

This folder is the Windows runtime of
[open-computer-use](https://github.com/iFurySt/open-computer-use)
(`apps/OpenComputerUseWindows`), MIT licensed, see `LICENSE`.

- Upstream version: v1.1.7, commit `375f19f37d1430764fe6bbea78c54c4fdfb4e3da`.
- Upstream test files are left out. Everything else is copied unchanged
  except for the changes below.

## Why we build it ourselves

Every tool call runs in a fresh PowerShell process. On a slow Windows computer
one start takes 1.5 to 8 seconds. Upstream 1.1.7 starts one process ahead of
time, which covers a single call. Aglit sends an action and then reads the
window right after it, so the second call still waited for a whole start.

## Aglit changes

- `prewarmed_bridge.go`: keep two runtime processes ready instead of one
  (`OPEN_COMPUTER_USE_WINDOWS_SPARE_RUNTIMES`, 1 to 4), and start them when
  the server starts instead of on the first call.
- `main.go`: pass the setting to the bridge and start the spares early.
- `runtime.ps1`: the accessibility tree walk and the per-node reads run in
  compiled C# (`OCUTree`) instead of PowerShell functions. The output is the
  same.
- `runtime.ps1`: the value of a node is read live only when the node has the
  value pattern. Other nodes have no value, and asking each one cost a failed
  cross-process call.
- `runtime.ps1`: process names come from `Process.GetProcesses()` instead of
  the `Get-Process` cmdlet.

Measured 2026-12-23 on a Windows build computer, in the signed-in desktop:
one `get_app_state` of a 466-node Chrome window took 1.5 to 1.7 s with 1.1.3
and with upstream 1.1.7, and about 0.9 s with this build, also when two calls
are sent back to back. The snapshot text is byte for byte the same.

## Updating

1. Copy the new upstream files over this folder and re-apply the changes above.
2. Run `node scripts/build-open-computer-use-windows.cjs --print` in
   `packages/desktop-app`. The build is reproducible on any computer with the
   Go 1.26.10 toolchain; put the printed hashes in
   `scripts/utils/open-computer-use-release.json` under `windowsBuild`.
