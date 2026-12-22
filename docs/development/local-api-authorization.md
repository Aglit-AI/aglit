# Local API authorization

Local routes require the app credential. The rule lives in
`packages/desktop-app/api/src/middleware/local-api-guard.ts` and applies to the desktop
API, the standalone API, the runtime supervisor's local routes and the Electron bridge.

1. **Guard, mounted first.** The `Host` must be loopback, an `Origin` must be local, and a
   cross-site browser request is refused.
2. **Credential, for every route.** A new route is protected without being listed.
   Exceptions: `GET /health`, the sign-in provider callbacks, and bundled interface files.
   A read without a credential is offered only to the bundled files, never to an API handler.

| Caller | Credential |
| --- | --- |
| CLI, SDK, agent tools, scripts, Host guests | `x-aglit-sdk-authorization`, from the profile's `ipc/sdk-ipc.json` |
| The app's own window, and requests the app forwards after its own authentication | `x-aglit-app-authorization`, added in the main process or by `withLocalAppAuthorization` |
| Local callers of the Electron bridge | `x-aglit-bridge-token`, the same SDK token; `/bridge/health` needs none |

The app credential proves only where a request came from. Routes that declare the SDK
credential in the OpenAPI schema still require it, because it carries operator powers.

Refusals are logged as `[LocalAPI] Refused a request` with the server, reason, method, path
and kind of caller. Header values and query strings are never logged. When adding a caller,
send its credential; do not add an exception.
