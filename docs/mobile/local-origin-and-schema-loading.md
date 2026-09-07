# Local mobile origin and schema loading

Development clients select the local hosted surface using the same origin resolver on
physical iPhone and other devices. Physical iPhone must not preserve a production
surface merely because local networking needs recovery. The configured canonical
HTTPS origin remains the WebView target; transport and certificate provisioning are
separate responsibilities. Production origin resolution is unchanged.

Native endpoint, environment, domain, and OAuth settings use explicit
`process.env.EXPO_PUBLIC_*` accesses before platform selection. Expo cannot bundle
computed environment-property names. The resolver retains platform, shared, then
default precedence for iOS, Android, macOS, and Windows. A focused regression runs
the actual Expo Babel transform and checks that all 45 public settings become
bundled environment references, with no unresolved `process.env` access. This
corrects configuration delivery; effective phone endpoints still require runtime
verification after Metro reconnects.

The current Metro launcher defaults to production-shaped endpoints even without
`--prod`. For local physical-device validation, start the existing Metro pane with
explicit local endpoint selection and a phone-reachable canonical API origin:

```sh
AGLIT_PUBLIC_API_URL=https://app.aglit.dev/api \
AGLIT_LOCAL_PUBLIC_API_ORIGIN=https://app.aglit.dev \
EXPO_PUBLIC_ENVIRONMENT=development AGLIT_METRO_MAX_WORKERS=1 \
pnpm --filter @aglit-ai/mobile-app run dev:metro-only --local-endpoints --port 8081
```

Reuse one server. If an existing server has incorrect launch-time settings, stop
that exact owned tree and restart its existing pane; starting another launcher
against an occupied port does not update the running process environment. After
Metro reconnects, use normal React Native JavaScript reload and verify effective
endpoints in the phone runtime. Source edits and debugger reconnection alone do
not prove that an already initialized configuration module has changed.

The generated tool registry stores full definitions only in `TOOL_SCHEMAS`.
`TOOL_SCHEMAS_BY_PROVIDER` indexes those same definitions by reference. Consumers
must treat generated definitions as shared schema data. Regenerate only this artifact
with `node scripts/sync/sync-tool-interface.js --schemas-only`, or use the normal
generator to refresh all tool interface artifacts.

On September 7, 2026, AGLE-1962's physical Web Inspector measured a 7,124,741-byte
Vite schema response taking 46.8 seconds. Removing the duplicated registry reduced
generated TypeScript from 2,344,912 to 1,311,494 bytes. A request through
`https://app.aglit.dev/` then returned a 3,697,066-byte transformed module. All 28
tool definitions and provider lookup values were compared before and after and
remained identical. This byte reduction does not establish a phone load-time win:
physical authenticated chat and stream-control validation remain open in AGLE-1962.

The local-origin change passed nine focused resolver tests. It also requires fresh
physical-device verification before deployment; a previous login screenshot does
not validate the changed resolver.

## Paired bridge runtime recovery

The physical host had a current bridge script paired with an older
`iphone-bridge-reliability.js`. Starting Metro forwarding failed with
`trackConnections is not a function`; Metro itself remained healthy but its
inspector listed no devices. Use the existing paired runtime installer rather
than copying individual bridge files:

```sh
node packages/desktop-app/scripts/iphone/install-host-ios-device-bridge.js \
  --target-host <physical-development-host> --update-runtime-only
```

This refreshes all required helper files and restarts the bridge while retaining
its LaunchAgent settings. Verify bridge health, matching installed/source helper
hashes, and the native app process afterward. Then restore forwarding through
`p1_iphone` `start_metro_proxy` with the current target and tunnel addresses.

During this recovery the app retained PID 52872, and both the physical iPhone and
Pixel XL subsequently reappeared in the existing Metro inspector. The focused
real-socket disconnect/shutdown test passed. This proves transport recovery only;
it does not prove authenticated app behavior or the remaining control matrix.
