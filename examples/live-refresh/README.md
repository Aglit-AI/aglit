# Live refresh scaffold

Minimal React/Vite router boundaries using this repository's installed dependencies.
No application architecture change or dependency installation is required.

From the repository root:

```sh
pnpm exec vite examples/live-refresh --config examples/live-refresh/vite.config.ts
```

For a standalone project, install React, React DOM, React Router DOM, Vite,
TypeScript and @vitejs/plugin-react-swc and use `vite` as the development script.
Use `vite`, not `vite preview`, for source iteration.

## Boundaries

```text
main.tsx                 createRoot once; bootstrap only
  App.tsx                component export; persistent router and session note
    EditorPage.tsx       component export; local draft and counter
```

Keep editable components in component-only export modules. Put contexts, stores,
clients and other runtime exports in separate modules. Type-only exports are fine.
Do not key the root/router by a build hash, timestamp or source revision. Do not
unmount the root in an HMR dispose handler. Ordinary component edits do not require
manual `import.meta.hot.accept`; the React plugin owns Fast Refresh.

If using a data router, keep its instance stable and use the router framework's
supported route-update integration. Recreating createBrowserRouter on every render
can discard router state. This example deliberately uses BrowserRouter and Routes.

## Manual check

Enter a session note and page draft, click Count, then change the EditorPage heading.
The heading should update while both text values, the count and URL remain. Editing
styles should also preserve state. Changing hook order can reset component state.
Navigating away from EditorPage naturally unmounts it; that is distinct from HMR.
Editing main.tsx, dependencies or Vite configuration may require a document reload.

## Mobile and backend

React Native uses Metro and its normal `registerRootComponent(App)` entry. Keep
editable screens in component-only modules, with stable navigation containers and
screen keys. This Vite scaffold is web-only; it does not qualify native refresh.
Our signed Dev client additionally initializes the existing Metro refresh adapter.
Its embedded web renderer has a separate Vite update connection.

For this repository's backend, reuse the registered router factory boundary in
[backend hot reload](../../docs/development/backend-hot-reload.md). Keep listeners,
service instances and auth middleware outside replaced handlers. A frontend root
change does not create backend HMR. Global/native changes still require explicit
owned restarts; do not disable reloads to conceal stale code.

## Aglit investigation

The existing runtime App is already a component-only default export and main.tsx
creates its React root once. No root/router rewrite was established as necessary
for ordinary child-component updates. The web Vite configurations previously
imported constants through the entire shared-types barrel; the private launcher's
config-dependency watcher therefore included unrelated contracts. Their imports
now target local-dev-origins directly. Config edits still legitimately reload.

The private contract prebundle now filters unchanged executable output, and the
mobile resume/reconnect timer no longer replaces the document. See
[refresh continuity](../../docs/development/frontend-hot-refresh.md) for update
holds during security-code entry and remaining reload boundaries. This example
is not authenticated Console or native acceptance.

## Native entry scaffold

Keep the Expo entrypoint equally small:

```js
import { registerRootComponent } from 'expo';
import App from './App';
registerRootComponent(App);
```

Mount a component-only startup boundary alongside the navigator inside App.
Put notification/telemetry/refresh effects there with cleanup, rather than
importing their changing dependency graphs into index.js. Our implementation is
`packages/mobile-app/components/MobileRuntimeBootstrap.tsx`. This prevents those
updates from needlessly reaching a non-React entrypoint; it does not suppress
legitimate native or incompatible module reloads.
