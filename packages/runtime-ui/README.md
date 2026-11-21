# Runtime UI

`@aglit-ai/runtime-ui` owns the existing React renderer: application routes,
components, hooks, stores, browser API clients, localization, styles, and overlay
renderers. Desktop and browser-hosted runtime views use the same source.

Desktop retains Electron main/preload, native contracts in `desktop-app/shared`,
the Desktop API, HTML shells, public assets, and packaging. Its `src` directory
contains only side-effect imports that launch runtime-ui entries. These preserve
existing `/src/*.tsx` URLs for desktop, remote-access routing, and development.
The existing Desktop Vite configuration resolves renderer aliases into this
package and preserves the desktop build output and native entry contracts.

The package owns its TypeScript configuration and browser dependency manifest.
Run the focused compiler with `pnpm --filter @aglit-ai/runtime-ui type-check`.
Use the existing Desktop development entry to exercise the UI; this package does
not start a second backend or introduce a separate authentication boundary.

This is a source-ownership extraction. Existing Electron capability checks,
window bridge declarations, and imports of desktop native transport contracts
remain. It does not establish native mobile UI parity or remove those platform
boundaries.

New-chat links can include `desktopFullscreen=1` (for example,
`/chats?employeeId=<employee-id>&desktopFullscreen=1`) to open the existing desktop
stream in full screen when it becomes available. This is a one-time launch
preference: closing full screen does not reopen it, and ordinary links keep the
current layout. Existing device authorization and stream setup still apply.
