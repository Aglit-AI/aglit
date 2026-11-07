# Source Computer Use private transport

Use an existing signed-in Tailscale host and the isolated source Computer Use profile. Set `AGLIT_DEV_TAILSCALE_ORIGIN` (or the profile's `development.json` `tailscaleOrigin`) to that original host's HTTPS MagicDNS origin, including its dedicated Serve port. Do not use public Funnel. The enrolled Aglit device ID and account approval remain owned by the native app.

The existing local development API also needs the same device ID and origin in `vars.AGLIT_DEV_TAILSCALE_ORIGINS`. This operator-owned map routes already-authorized device requests; device registration alone does not add a route. Preserve other entries, account-server selection and private credentials. Never copy an existing account's credentials to a different server. This configuration changes an existing local worker, not Cloudflare resources.

`run-computer-use.cjs` verifies the online original Tailscale hostname before starting the app, creates only the missing declared loopback proxy, and reads the saved route back. It refuses a conflicting route or public Funnel. An existing matching route is unchanged. `--prepare-only` does not change network configuration. The remote port must belong to the isolated profile's recorded port range.

On macOS the bundled Tailscale executable serves both GUI and CLI modes. The launcher forces `TAILSCALE_BE_CLI=1`, including when started through a launch agent without shell variables; see the [official CLI instructions](https://tailscale.com/docs/reference/tailscale-cli?tab=macos). A failed CLI, mismatched host or invalid response stops startup with an actionable error.

Finish native sign-in, OS permissions and Anywhere Access approval through their existing protected UI. Verify the saved model connection and remote connected status after normal restart, then exercise the normal Console's live viewer and input. A running listener, saved On switch or registered device is insufficient. For macOS capture stalls, inspect pending screen/system-audio consent before considering service recovery; an Electron-thread timer cannot interrupt a blocked native CoreAudio call. Do not unconditionally restart the system audio service or remove OS authentication.

## Packaged Staging

The verified `ai.aglit.desktop.staging` package may use
`AGLIT_PRIVATE_TAILSCALE_ORIGIN` with its original Staging profile and the
`https://staging.aglit.ai` account server. The native environment descriptor and
profile validation remain required; a source process or environment variable
alone cannot select this mode. Production account origins remain rejected.

Use a distinct existing/admitted tailnet-only Serve port targeting Staging's
loopback remote-access listener (default 59518). After normal account sign-in and
OS-authorized Anywhere Access enrollment, map the observed Staging device ID to
that exact HTTPS origin in the original Staging host configuration. Preserve Dev
routes, device-code verification, identities and credentials. This routing setting
is not account enrollment or permission to copy Dev account/sync state. Configure
shared folders separately through the Staging account's normal sync tools.
