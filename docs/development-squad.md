# Cross-device development Squad

Run the real manager and employee workflow against isolated development runtimes
before releasing it. The application, task tools, managed identities, authorization,
and UI are unchanged. Only the local transport registrations and runtime data differ.
Production tasks do not exist in the development database; use real development
tasks instead of copying production task/session records.

Each device belongs to exactly one workspace. Team members use the shared workspace
manifest, including its harness configuration and role defaults; employee selection
does not select or create a separate workspace. The backend resolves the workspace
and employee profile from the registered device and its installed identity key.
Public navigation uses `/chats?employeeId=<employeeId>` without workspace identifiers.
Legacy runtime bindings remain a retirement dependency until their original owners
adopt and verify the current Dev origin through an idle owned restart. Do not
assume a browser origin change updates a background publisher.
The legacy local launcher supplies `AGLIT_APP_ORIGIN` (`https://console.aglit.app`) as the
publisher callback origin. Device tunnels use `AGLIT_DEVICE_API_ORIGIN`
(`https://{deviceId}-api.aglit.app`). Set those env values to choose the endpoint.

## Start the coordinator

Use the existing authenticated `https://dev.aglit.ai/` surface on the coordinator.
Create an untracked `.dev-locks/development-squad.json` configuration. Every device
must already exist in the managed-device registry, and the coordinator's installed
development key must match its registry identity. Example for Agle and Mike:

```json
{
  "devices": [
    {
      "deviceId": "6274c588cc041450",
      "origin": "http://127.0.0.1:55218"
    },
    {
      "deviceId": "17c125cde5b5f413",
      "origin": "http://127.0.0.1:55318",
      "ssh": {
        "destination": "admin@192.168.64.2",
        "jump": "aglit@mike.<tailnet>.ts.net",
        "hostKeyAlias": "mike-managed-guest",
        "remotePort": 55218,
        "publicApiPort": 58887,
        "webProxyPort": 8788
      }
    }
  ]
}
```

Use the target's existing authorized SSH account and verified host key. The example
is topology configuration, not a new identity or permission grant. A direct SSH
target can omit `jump` and `hostKeyAlias`. Loopback origins and remote development
ports must use the isolated dev range starting at the shared `SERVER_PORT` default
(55217); packaged supervisor ports are not valid targets.

After coordinating existing local verification work, start the normal dev launcher:

```sh
AGLIT_DEV_SQUAD_CONFIG="$PWD/.dev-locks/development-squad.json" pnpm run dev:desktop-only
```

On PowerShell, set `$env:AGLIT_DEV_SQUAD_CONFIG` to the absolute configuration path,
then run `pnpm run dev:desktop-only`.

The local Worker launcher writes only local `SUBDOMAIN_REGISTRY` entries, using
public keys from the canonical managed registry. It disables local registrations
for devices outside the selected roster. `--prod`/`--remote` is rejected when a
development Squad is configured. SSH forwards are owned by the launcher and close
with it. A disconnected forward reports a transport failure; restore the connection
and restart the coordinator. There is no custom retry loop. Unknown host keys are never accepted
automatically. No production registration, private-key distribution, or device
bootstrap is performed by this transport setup.

Choose an unused coordinator port for each SSH `origin`; do not assume the example
port is free. Startup now checks those ports before writing the local Squad
registrations. An occupied port fails explicitly and leaves its existing owner
running. This prevents an old local runtime from occupying the address intended
for a remote employee. Check the reached runtime's device alias as well as health
before testing manager delegation.

## Start each participating development runtime

On each remote employee, use its existing checkout, installed managed identity,
and isolated `Aglit AI (Dev)` data. Point its delegation API at the reverse SSH
forward configured above:

```sh
AGLIT_DEV_SQUAD_API_ORIGIN=http://127.0.0.1:58887 pnpm run dev:desktop-only
```

PowerShell equivalent:

```powershell
$env:AGLIT_DEV_SQUAD_API_ORIGIN = 'http://127.0.0.1:58887'
pnpm run dev:desktop-only
```

Keep the packaged application, production signer, and production tunnel running.
Every participating development runtime must trust the coordinator Worker's
verification public key through `AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY` in its
development environment. Compare the SHA-256 fingerprint of the public key's
SPKI DER bytes with the key derived from the running coordinator's signing key.
Distribute only that public verification key; keep the signing private key on the
coordinator. Verify the value loaded by the running runtime after restarting an
idle development launcher. A health response alone does not verify this trust:
an actual authenticated scoped request must pass the existing Worker identity
middleware. A mismatch correctly returns `REMOTE_WORKER_IDENTITY_INVALID`.

Use the coordinator's `dev.aglit.ai` browser surface for the initial cross-device
gate through the existing private gateway. The following participant loopback
forwarding procedure is legacy compatibility guidance; it does not migrate that
gateway or existing runtime bindings. To use a legacy participant's browser, set its optional `ssh.webProxyPort` to the
local HTTPS proxy port used by its existing `console.aglit.app` setup (normally 8788).
First coordinate stopping that participant's idle local Worker/proxy; keep its
development desktop runtime and production services running. The same SSH
connection then forwards the browser's HTTPS traffic to the coordinator's
existing TLS proxy. The participant must trust the coordinator's development TLS
certificate through the normal local setup. No hostname, authentication, browser
profile, or application route changes. Occupied forwarding ports fail explicitly;
the launcher does not terminate their owners. Without this option, a participant's
separate local Worker does not share the coordinator's routing or trust merely
because workspace metadata renders.

Node/Electron publisher requests also need that public CA: system/browser trust
alone is insufficient. Set the participant's development `NODE_EXTRA_CA_CERTS`
to a PEM bundle containing the coordinator's public CA and any existing local
development CAs. Keep private CA keys on their original hosts. This setting is
loaded when Node starts, so apply it before launching the idle development
runtime. Verify a Node HTTPS request to `https://console.aglit.app/` without disabling
certificate checks, then verify the actual publisher. Never set
`NODE_TLS_REJECT_UNAUTHORIZED=0` to work around a trust mismatch.

The shared dev-user-data configuration sets the delegation API after dotenv loads
and rejects packaged-data sharing in Squad mode. The existing model proxy remains
the inference path; this feature does not change provider credentials or speed.

## Routing and acceptance

```mermaid
sequenceDiagram
  participant UI as dev.aglit.ai
  participant W as Local Worker with isolated KV
  participant M as Mike development runtime
  participant E as Employee development runtime
  UI->>W: Authenticated scoped manager chat
  W->>M: Existing signed runtime request over dev transport
  M->>W: Managed-key signed employee task request
  W->>W: Existing manager/team/task authorization
  W->>E: Existing signed request via registered dev transport
  E-->>W: Real task/session result and scoped proof
  W-->>M: Existing delegation response
  UI->>W: Inspect task, chat, and proof
```

An absent registration, closed forward, or stopped development employee fails;
there is no production fallback in Squad mode. IDs remain routing context and
never replace the consolidated authorization checks.

Before claiming this setup works, verify actual manager task creation and launch,
employee tool activity, completion, persisted task state, and visible proof from
an employee other than Agle. Inspect the authenticated product after refresh.
Also exercise an unavailable development target, unauthenticated scoped requests,
and mismatched manager/employee scope. Confirm production registrations and
sessions remain unchanged. Syntax checks or SSH readiness alone are not E2E proof.

Dev startup no longer kills processes discovered by port. An occupied port is a
setup error; stop or reuse its known owner rather than terminating browsers,
clients, or unrelated active runtimes.

Managed macOS development signing reuses the same keychain preparation as deployment.
When the existing dev bundle needs signing, startup unlocks the configured managed
keychain and prepares its existing codesign access before signing with the selected
Developer ID identity. An already valid dev signature remains untouched. A signing
failure stays a startup error; development does not replace the identity with ad-hoc
signing or modify production bundles.
