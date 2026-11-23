# Computer Use CLI and host onboarding
> Readable guide: [Computer Use](../.aglit/wiki/product/computer-use.md). This file remains the working note.


The CLI installs the existing obfuscated Desktop release as Aglit Computer Use in
a dedicated per-user `Aglit Computer Use` directory. Mini Computer retains its
own host/VM lifecycle. Desktop signing identifiers, helper names and release asset
names stay stable while visible product names distinguish the applications.

```mermaid
flowchart LR
  CLI[aglit CLI] -->|native SDK token handshake| Control[Computer Use native controls]
  Control -->|current explicit account| Auth[Aglit login and team APIs]
  Control -->|existing device identity and session services| Access[Anywhere Access]
  Viewer[Authenticated Console viewer] -->|existing device-bound encrypted transport| Access
  Access --> Desktop[This physical desktop]
  Mini[Mini Computer] --> Guest[Original guest VM]
```

## Native control boundary

The native request contract is enforced by `validateComputerUseInput` in
`packages/desktop-app/api/src/services/sdk/computer-use-control.ts`. The old,
unconsumed JSON schema was retired because it duplicated an incomplete command
list. HTTP and tool contracts continue to use their generated OpenAPI schemas.
`/computer-use/control` is a native SDK socket operation, not an HTTP route. It is
not registered in tool discovery or the remote proxy. The existing SDK handshake
must succeed before it is dispatched. The private installation receipt binds the
profile to the actual installed executable. Managed/guest identity environments
are rejected. Unknown fields are rejected before command side effects. Commands
are serialized, and a completed uninstall rejects further commands.

This is local OS-user authority, not a security boundary against arbitrary code
already executing as that OS user. A remote session token, a device ID, a role or
a `--team` selector is insufficient to invoke the native control operation.

Enabling reuses the desktop handler's current explicit OAuth account, persistent
device key and Anywhere Access checks. Disabling closes this installation's tunnel
and revokes its viewer sessions without writing an account-wide disable setting.
Uninstall requires an acknowledged deletion of the exact user-owned registration
before credentials are purged. It does not use a legacy account-wide deletion
fallback. The user's shared provider credentials, browser profile and VM files
are outside its cleanup root. No missing SSH key or ACL is repaired by granting
new host access.

## Encryption and authorization evidence

The CLI introduces no alternative remote transport or cryptography. Existing
remote-session crypto uses authenticated AES-GCM envelopes and device-bound
bootstrap/request proofs. `packages/crypto/src/device-identity.ts` explicitly
requires a trusted anchor outside the relay: self-signed proof alone is not trust.
HTTP/SSE channel decoding rejects unauthenticated successful responses. Desktop
video/input use the existing WebRTC host/viewer and signaling paths.

These source properties do **not** establish a deployment-wide E2E guarantee.
Before claiming end-to-end security for a serving release, use an authenticated
viewer on a separate device and establish all of the following for the exact
installed revision:

| Check | Required outcome |
| --- | --- |
| Account and device binding | The host appears under the intended signed-in account with its own persistent identity. |
| Viewer bootstrap | The verified device identity, encryption and signing keys bind the actual viewer session. |
| Remote desktop | Advancing video plus a harmless visible click and disposable typing work after reconnect. |
| Transport failures | Altered ciphertext, plaintext downgrade, wrong keys and replay fail before capture/input effects. |
| Authorization failures | Signed-out, unrelated-account, wrong-device and pending/revoked-member access are denied. |
| Signaling and media | SDP/fingerprints and input are protected by the authorized endpoint channel; actual media remains endpoint-encrypted over relay use. |
| Disable/revocation | Existing viewer sessions lose access, and new attempts fail. Other computers remain available. |
| Provider | A real response uses the selected local provider login. Login metadata alone is insufficient. |
| Restart and cleanup | The hidden application and tray return on login; uninstall removes startup, registration and private data without touching Mini Computer or VMs. |

## Onboarding

The terminal wizard installs the signed runtime, names the computer, signs in,
shows account team memberships and the authorized pipeline-device catalog, and
selects a locally authenticated AI provider. Successful setup and `aglit start`
open the Desktop window by default. `aglit init --headless` keeps setup headless;
`aglit start --headless` hides the window without disabling access. Login startup
remains headless.
Window changes use the same serialized, owner-authenticated native socket.
`aglit pipelines --open` opens the existing encrypted viewer; the CLI does not
substitute a plaintext endpoint for device pipeline contents. `--json` preserves
unattended use, and `init --account` verifies the real signed-in email before
enabling access.

For native shell development, run `node scripts/dev/computer-use-window.cjs`
with the existing toolchain installed, or pass its existing absolute root as
the only argument. This opens a temporary development window using the same
window-mode component: `h` shows it, `b` hides it, and `q` exits. It starts
headless, exits after 60 seconds, and removes its temporary profile after the
native process closes. It never signs in, enrolls a device or starts remote
access. Full signed-installer and account acceptance remain separate checks.

Discover the authorized tailnet desktop hosts through Tailscale; exclude mobile
devices from a desktop installer. Resolve the original physical host and logged-in
runtime user for each target. Preserve guest enrollment and its existing work.
Use an existing trusted SSH/Tailscale SSH path. Unknown host keys, rejected
credentials and missing GUI/consent are reported per host, not bypassed.

Only use an admitted published signed artifact carrying
`computerUseControlVersion: 1`, `runtimeMinified: true`, and the exact release
source commit. A draft archive or a healthy process is not delivery. Install,
sign in, name the computer, select its provider, grant OS permissions, then verify
the account registration and remote viewer behavior above. Record the installed
revision and outstanding acceptance in the existing task/chat.

Anywhere Access requires a two-factor security code by default; an explicit off preference is preserved. In CLI headless mode, incoming connection requests display the code in a native window without opening the full app. This requires a logged-in graphical desktop session; an SSH-only/server environment cannot display the prompt. Codes are not printed to the terminal.

The CLI and its signed Desktop runtime are published through npm. Desktop Pipeline publication and public native-inspection readback use npm; they do not create or upload GitHub releases. Native signing, artifact privacy inspection and cohort tool verification remain required.

## Guest Desktop updates

The store-distributed Host keeps ownership of the original VM and receives its
own updates through the store. Guest Desktop polls its selected stable or canary
npm runtime channel automatically. Its updater uses the shared CLI downloader in
`packages/cli/src/runtime-download.cjs`; this does not install a separate Computer
Use profile or run the interactive CLI wizard inside an existing guest.

Release discovery requires the matching published native qualification package.
The downloader verifies npm package integrity, each runtime part, and the complete
ZIP before the existing native supervisor admits and activates the candidate.
Active sessions, rollback generations, account state and VM identity remain under
that supervisor. Explicit updater holds remain effective. Guest polling, native receipt admission and Windows baseline acquisition use
the same npm release reader and CLI part stream. GitHub release and delta URLs
and cached-ZIP fallback paths are removed. A missing qualification
keeps the installed runtime serving and reports a publication error.
