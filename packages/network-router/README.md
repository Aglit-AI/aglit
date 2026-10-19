# Aglit Network Router

Versioned router-side programs and notes for Aglit Labs network isolation routers.

## GL-SFT1200 Upstream Watchdog

`router/gl-sft1200/aglit-wwan-watchdog` monitors the Wi-Fi upstream used by the GL.iNet repeater path. It is intentionally small POSIX shell for stock OpenWrt/GL.iNet firmware.

Behavior:

- treats the router as healthy when either the upstream gateway or a public probe responds
- after repeated upstream failures, first bounces `wwan`
- if the link is still failed after the soft bounce, restarts the GL.iNet repeater service
- rate-limits recovery attempts with a cooldown
- logs all actions through `logger` using tag `aglit-wwan-watchdog`

The script carries no SSIDs, passwords, or site secrets. Router credentials and saved network definitions stay on the device.

Suggested install paths on the router:

- `/usr/sbin/aglit-wwan-watchdog`
- `/etc/init.d/aglit-wwan-watchdog`

The service can be enabled with:

```sh
/etc/init.d/aglit-wwan-watchdog enable
/etc/init.d/aglit-wwan-watchdog start
```

## Build and deploy

`pnpm run build` checks both POSIX shell programs and stages the router install
tree under `dist/`. `pnpm run deploy -- --host root@router-host` installs that
built tree over existing SSH access, enables the watchdog and restarts it.
The SSH account must already have permission to write the two install paths.
There is no default router or credential provisioning. Deploy never rebuilds.
