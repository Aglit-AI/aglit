# Host sunset, phase 2: a computer signs in and registers itself

Part of [the Host sunset plan](host-sunset-plan.md). Phase 2 moves sign-in,
registration and identity into each computer's own runtime
(`packages/desktop-app`), the same way for "this machine" and for a VM, so the
separate Host app no longer has to own any of it.

Line references are to `master` at 1d67b7fa39 (2026-11-25) unless a section says
otherwise.

## A. Why the 2026-11-25 mini computer stayed signed out and unregistered

Observed on Miki (Mac Host build 324, mini computer runtime 5.0.23030): the owner
signed in from the Host window with Email, Teams showed his Personal Team, but the
guest's `cli-installation/last-runtime-status.json` said `email: null,
enabled: false` and the mini computer never appeared in the account.

### What the window was signed in to

The Host window is not the mini computer's UI. In Production it loads the hosted
Console (`console.aglit.ai`) and exposes the guest only through the
`electronAPI.customerHost` bridge:

- `packages/host-app/electron/customer-controller-main.ts:499` picks
  `CUSTOMER_HOST_CONSOLE_SETUP` or `CUSTOMER_HOST_CONSOLE_ORIGIN` as the page;
  only a signed development guest loads its own `/setup/local-employee`.
- `packages/runtime-ui/src/hooks/useAuth.ts:239-246` (added in 355befaed2,
  "route Host sign-in through Console", 2026-11-22): when `customerHostBridge()`
  is present, every provider button goes to the hosted Console login instead of
  the guest's own `/oauth/<provider>/auth-url`.
- `useAuth.ts:158-170`: with the bridge present, "who is signed in" is read from
  the public API `/users/me` with the window's cookies. The comment at line 161
  says it outright: "Guest SDK authorization never authenticates a cloud account."

So Email sign-in created a Console web session in the Host window. That session
is what loaded the Personal Team. Nothing writes a session into the guest
runtime's own `OAuthStorageHelper` store, which is where the guest's status
reads `email` (`packages/desktop-app/electron/mini-computer-cli.ts:46-48`). The
guest stayed signed out because, by design, it is never asked to sign in.

### What should have registered the mini computer, and why it did not run

On an ordinary computer the runtime registers itself: after its own sign-in,
the CLI's `aglit init` calls the native control actions `login`,
`register-local-device` and `enable`
(`packages/desktop-app/electron/computer-use.ts:602`, `:650`, `:652`).
`enable` goes through `PUT /system/settings/anywhere-access`
(`packages/desktop-app/api/src/routers/system-router.ts:1837-1862`), which
requires the runtime's own account session
(`packages/desktop-app/api/src/services/remote/anywhere-access-setting.ts:15-29`)
and then publishes the device to `/users/me/devices` under the runtime's
`remoteAccessDeviceId`.

For a CLI mini computer that path is closed at three independent layers:

1. **Control.** The mini computer registers a separate native control
   (`mini-computer-cli.ts:86`). The dispatcher admits only `status`,
   `update-status`, `update-prepare` and `update-accept`, and throws "Mini
   computer enrollment and settings remain owned by the Host" for `login`,
   `register-local-device`, `enable`, `setup-team`, `register-team`,
   `enroll-team` and `invite`
   (`packages/desktop-app/api/src/services/sdk/computer-use-control.ts:189-190`).
   That restriction dates from the 2026-11-03 checkpoint (cb617e05e1). The
   Host-side enrolment it refers to was never written: the Host sends a mini
   computer only `status` (readiness probe in `customer-mac-cli-bootstrap.ts`,
   whose header at line 7 says "no owner adoption, CLI launch or guest account
   changes") and the update actions (`customer-controller-main.ts`). Nothing in
   `packages/host-app/electron` or `packages/host-setup-shared/src` asks a mini
   computer to sign in, register or enable Anywhere Access.
2. **Sign-in.** As above, the UI deliberately sends sign-in to the Console
   session, never to the guest (`useAuth.ts:239-246`).
3. **Publishing.** On a Mac the mini computer is launched with
   `AGLIT_LOCAL_GUEST_REMOTE_PUBLISHING_ENABLED=0`
   (`packages/desktop-app/electron/mini-computer-environment.ts:15`), which turns
   the runtime's remote-access master switch off
   (`packages/desktop-app/api/src/config/remote-config.ts:115-117`). Even with a
   session and an admitted `enable`, a Mac mini computer would not publish a
   tunnel. The same flag is part of the "guest is safe" check
   (`packages/desktop-app/api/src/services/native-execution-admission.ts:46-61`,
   `:84-86`): a guest that publishes is treated as no longer isolated. On
   Windows the flag is `1`.

The status file therefore told the truth: `email: null` because the guest had no
session (layer 2), `enabled: false` because nothing was allowed to call `enable`
(layer 1), and on a Mac it could not have connected anyway (layer 3).

### What registration depends on

| Dependency | Needed? | Where |
| --- | --- | --- |
| The runtime's own Aglit session | yes, for `enable`, teams and invites | `anywhere-access-setting.ts:15-29`; `computer-use.ts` calls `account()` first in each action |
| Anywhere Access on | yes, to appear as a registered computer and to create or join a team | `packages/desktop-app/api/src/services/remote/account-team-setup.ts:12-13` |
| Security codes (second factor) | always on; cannot be turned off, only confirmed | `computer-use-control.ts` `enable` validation (`requireTwoFactor` may only be `true`); `anywhere-access-setting.ts:38-39` |
| A team | no. A registered computer lands in the owner's Personal Team; team creation needs a registered computer, not the other way round | `account-team-setup.ts` |
| Store subscription or entitlement | no. Store billing only gates the App Store purchase UI in the Host window (`packages/host-app/electron/customer-mac-store-billing.ts:31-58`); nothing in sign-in, registration or Anywhere Access reads it | — |
| Screen Recording and Accessibility | only for `enable` on "this machine" (`computer-use.ts:654-656`); a VM guest needs them granted inside the VM | — |

### Fix, in phase 2 terms

Sign-in, `register-local-device` and `enable` run in the computer's own runtime
for a VM exactly as for this machine; the Host-owned restriction goes; the Mac
guest's publishing flag follows the owner's Anywhere Access choice instead of
being forced off. Sections B to E below record what changed.

## B. Identity: one random identity per install, and per VM

### Before

`RemoteAccessService.resolveRegisteredDeviceId`
(`packages/desktop-app/api/src/services/remote/remote-access-service.ts`) picked a
computer's id in this order:

1. a managed-device override (packaged managed runtimes only);
2. the saved `remoteAccessDeviceId` setting;
3. for "this machine" (`--computer-use`, or a packaged Dev/Staging build):
   `resolveNativeComputerIdentity` (`packages/desktop-app/shared/native-computer-identity.cjs`),
   a random UUID kept per OS user and account server;
4. otherwise `getHardwareDeviceId()` from `registered-device-info.ts`:
   `sha256(hostname:platform:arch)` cut to 16 hex characters, saved into the
   setting on first use.

A mini computer is launched with `--aglit-mini-computer-cli` and an empty
`AGLIT_REMOTE_ACCESS_DEVICE_ID` (`mini-computer-environment.ts:15-16`), so on a
Production runtime it fell through to step 4. Every VM made from the same image
has the same hostname, platform and chip, so two different mini computers on one
Mac both saved `15276bb488391658`. Its status file also shows that id, or
`mini-computer:<owner sha256>` before anything has asked for one
(`mini-computer-cli.ts:56`).

### After

- **VM computer.** Its id comes from `resolveMiniComputerIdentity`
  (`native-computer-identity.cjs`), stored in the VM's own profile as
  `mini-computer-identity.json` (0600) together with the SHA-256 of the VM's
  private enrolment record `native-local-owner.json`. That record is written once
  per VM by the Host and carries the VM's own `vmId` and `enrollmentRevision`
  (`packages/cli/src/mini-computer-installation.cjs` `readContext`), so the
  identity is bound to this install and to this VM.
  - First run: a new random UUID, unless this computer had already published
    itself under its saved id (a `registration-owner` record for that id, or
    Anywhere Access on), in which case that id is kept. No mini computer could
    publish before phase 2 (section A), so in practice every existing mini
    computer moves from the hostname hash to its own UUID; nothing registered
    changes.
  - Later runs: the same UUID.
  - If the enrolment record no longer matches (a copied disk or a re-enrolled
    VM), the computer gets a new UUID and drops `registration-owner`, its team
    record and Anywhere Access, so it can never act as the computer that was
    registered before.
- **This machine.** Unchanged: `resolveNativeComputerIdentity` still keeps the
  saved id, so every registered native computer keeps its identity.
- **Anything else** (an ordinary install without Computer Use): keeps its saved
  id; a new install gets a random UUID instead of the hostname hash.
- `getHardwareDeviceId()` is removed, together with the `persistentDeviceIdHash`
  diagnostic field of the Anywhere Access tool, which was its only other use.

Run on Agle with a scratch profile: a fresh VM profile with the old hash saved
got a UUID; a second run returned the same UUID; a different enrolment hash
rotated it; a published install kept `e0677a88-…`. The identity file is 0600.

## C. A computer signs in and registers from its own runtime

### What changed

- **One implementation for every computer.** Sign-in, registration, Anywhere
  Access and team actions (`login`, `account-server`, `account-sign-out`,
  `register-local-device`, `enable`, `disable`, `open-teams`, `teams`,
  `register-team`, `setup-team`, `enroll-team`, `invite`) moved out of
  `packages/desktop-app/electron/computer-use.ts` into
  `packages/desktop-app/electron/computer-account-control.ts`. "This machine"
  and a VM computer (`mini-computer-cli.ts`) both run it, so the CLI's
  `aglit init` does the same thing on either.
- **Restriction removed.** `computer-use-control.ts` no longer throws "Mini
  computer enrollment and settings remain owned by the Host"; a VM computer
  admits the same account actions (`COMPUTER_ACCOUNT_ACTIONS`). Anything else
  is still refused there.
- **Owner binding for a VM.** `PUT /system/settings/anywhere-access` now binds
  the registration owner on a VM computer exactly as on this machine
  (`system-router.ts`, `computerUse` includes `--aglit-mini-computer-cli`). So
  sign-out revokes the VM's device registration, and a different account cannot
  take over the VM's registration.
- **Publishing on a Mac VM.** `remote-config.ts` turns the remote-access master
  switch on for a CLI mini computer. As on this machine, nothing is published
  until the signed-in owner turns Anywhere Access on. The launch flag
  `AGLIT_LOCAL_GUEST_REMOTE_PUBLISHING_ENABLED` is left as it was, because the
  supervisor's "guest is safe" check reads it during setup and updates
  (`native-execution-admission.ts`, `runtime-generation-supervisor.ts`).
- **Providers.** `login` now takes `provider_id` `google`, `apple`,
  `microsoft` or `email`; a company account server keeps its own providers.
  - Google, Apple and Microsoft open in **the computer's own browser**: the VM's
    browser for a VM, shown in its desktop viewer. The provider's callback comes
    back to that runtime's loopback or URL scheme, so no outer app sees a code
    or token. A browser on the outer Mac cannot be used: Google's hosted relay
    returns the code to the loopback of the machine that ran the browser
    (`user-oauth-router.ts` `DEFAULT_REDIRECT_URI`, `buildDesktopOAuthState`), so
    an outer app would have to carry the code.
  - Email: `localEmailSignIn` (`account-server-service.ts`, formerly
    development-only) now also works against Aglit's hosted account servers.
    The runtime requests the code, the person types it, and the runtime stores
    the session. The local window's Email button uses it too.
  - CLI: `aglit init` asks which provider to use on the Aglit server, and
    `--auth-provider google|apple|microsoft|email` is accepted there
    (`packages/cli/src/setup-account.cjs`, `ui.cjs`).

### Zero-trust checks

- Keys and the account session are created and kept in the computer's own
  profile. The Host only relays native control calls it already carried; it
  never receives a token, code or key.
- Revocation and user removal paths are unchanged and now cover VM computers:
  `disable` and `account-sign-out` delete `/users/me/devices/:deviceId` for the
  VM's own registration, and Anywhere Access refuses a different signed-in
  owner.

### Not done in this step

- **Host window UI.** When the runtime UI runs inside the Host window with the
  `customerHost` bridge, `useAuth.ts:239-246` still sends sign-in to the
  Console. The bridge carries only runtime API operations marked `localSdk`,
  and the OAuth routes are not among them. Moving that button onto the
  computer's own sign-in needs a `localSdk` runtime route. That belongs to the
  local access layer, where the window shows the VM's own UI (plan, phase 2/3).
  Until then a VM computer signs in through its CLI (`aglit init` inside the
  VM) or its own window.
- **Apple inside a VM.** Apple returns through the `aglit-ai://` URL scheme
  (`electron/main.ts`, `oauth/apple/callback`). Whether a CLI-installed runtime
  inside a VM owns that scheme is checked in the live run below.

## D. Create a team: this computer, named computers, model pool warning

Commit b064f42786.

- **Default.** The picker lists the computer the user is on first, marked
  "(This computer)", and selects it when it is an eligible Personal Team
  computer. "The computer the user is on" is `useNativeLocalDeviceId`: the
  native runtime's own device on this machine, and the VM computer when the
  window shows a VM. A plain browser has no such computer, so nothing is
  preselected there.
- **Labels.** Each computer is shown by its own registered name (the
  `specs` model name the runtime publishes, as `getRegisteredComputerDisplayName`
  does), then its employee and platform, e.g. "Mac mini · Lucas · Mac". The
  team record has only the employee name; the rest comes from the device
  inventory already loaded on this page. `desktopLabel` is not used, because
  the Public API derives it from the employee name, not the computer.
- **Model pool warning.** When the selected computer hosts accounts or models
  in its Personal Team's shared model pool (`/team/account-pool`), the dialog
  says how many and that the move changes who can use them before the user
  confirms.

`packages/runtime-ui/src/management/teams/browser.ts` takes three optional
navigation hooks (`computerLabel`, `currentDeviceId`, `modelPoolWarning`).
`ManagementSettings.tsx` supplies them. Views without the hooks keep the old
behaviour.

## E. What 6455fae0… and ed5ce346… are (read-only)

Nothing was registered, removed or changed.

| Device id | What it is | Evidence | State on 2026-11-25 |
| --- | --- | --- | --- |
| `6455fae0-2616-4cd1-8be2-6b94792a3bb7` | **Brian's Production Computer Use** (`aglit@MacBookAir`, profile `~/Library/Application Support/Aglit Computer Use/profile`, origin `console.aglit.ai`). The deleted static registry called it "Brian Host", the original physical Host CLI identity. | Brian's `native-devices/*.json` binds this id to its Production profile; `aglit status` on Brian reports it; the removed registry (`2d87703899^`) lists it with `dns: brian.<tailnet>.ts.net`. | Running; listening on `127.0.0.1:49128`, the port the Production routing binds to it (tunnel `0de593c2…`). Member of Allen's Production Personal Team as employee "Lucas". |
| `ed5ce346-9c24-4142-9b38-37b30cf205fe` | **"Mike (Dev)"**: an earlier Dev profile on Mike that was registered to Allen's Production account. | Allen's Production Personal Team (`aglit teams list` and `aglit ssh list` on Mike) lists it as "Mike (Dev)", platform mac. It was added to the Production routing on 2026-11-04 (`8df155493d`) with port 57418, a Dev native API port (compare Eglit's Dev route to `127.0.0.1:57318`). | **Stale.** No profile on Mike holds it: Mike's native identities are `f7a52289` (Production), `1492603f` (Staging), `30ee75e0` (dev.aglit.ai) and `f318bc97` (local swarm). Nothing listens on 57418 anywhere. Not present on Agle, Eglit, Iris, Joe or Brian. |

Also checked: neither id is in any native identity record, setting or log on
Agle, Mike, Eglit, Iris, Joe or Brian (Brian's Customer Host data included),
apart from Brian's own Production record for 6455fae0. Milly was unreachable
over SSH from Agle. Miki was not touched.

**Recommendation**

- Keep `6455fae0` as is. It is a live, correctly bound native computer.
  Phase 2 identity keeps native ids (section B), so it stays the same after
  updates. Two things only Allen can decide: whether Brian's Production
  computer should be in Allen's Personal Team, and what its employee name
  should be; it is currently shown as "Lucas", like Agle and Mike.
- Retire `ed5ce346` once Allen agrees. That means removing "Mike (Dev)" from the Production
  Personal Team through the normal user/device removal (which revokes its
  key), then dropping its `AGLIT_PRIVATE_DEVICE_PORTS` entry and its
  `DEVICE_VPC_ED5CE346…` binding from the Production routing at the next
  approved Public API deploy. The Cloudflare tunnel `3892c4d7…` then has no
  user and can be deleted with Allen's approval. All of these are Production
  changes and wait for him.

### Outcome: ed5ce346 removed (2026-11-26, approved by Allen)

- **Re-checked first:** still stale. No native identity record on Agle, Mike or
  Brian, nothing listening on 57418, and it was listed as unavailable
  (`tunnel_unreachable`).
- **Removed** through the product's employee removal: `p1_employee`
  `remove_registration` (`employee_id` = Mike's installed employee
  `617a1093…`, `device_id` = `ed5ce346…`, `confirm: true`). It ran on Mike's
  signed-in Production runtime over the same local tool channel the `aglit`
  CLI uses. The runtime checked the device was in the signed-in account and
  deleted the registration (`DELETE /users/me/devices/:id`). Result:
  `removed: true`, `data_deleted: false`. The CLI has no command for this; the
  app's employee menu calls the same tool.
- **Afterwards:** `aglit devices list`, `aglit ssh list` and
  `aglit devices health` on Mike no longer list it. `f7a52289` (Mike) is
  online. `e0677a88` (Agle) and `6455fae0` (Brian) report offline, with last
  heartbeats on 2026-11-07 and 2026-11-04. Those dates predate the removal,
  and both registrations are unchanged.
- **Still pending:**
  - Personal Team's roster (`aglit teams list`, revision 1) still names
    `ed5ce346 "Mike (Dev)"`. Deleting the registration does not prune the team
    directory, and no team action removes a computer from a roster:
    `move_device` only moves it to another team. Pruning it needs either a
    product fix that removes a deleted device from its team, or an explicit
    roster removal.
  - Its `AGLIT_PRIVATE_DEVICE_PORTS` entry (57418) and
    `DEVICE_VPC_ED5CE346…` binding stay in the Production routing until the
    next approved Public API deploy. After that, tunnel `3892c4d7…` has no
    user and can be deleted with Allen's approval.

## Live run (for a person, about ten minutes)

**Status: not done.** The steps below need someone at Agle's screen and two
sign-ins, which agents do not do. Everything else in A–D was checked without a
screen: see each section.

The runtime is a Production-identity build, so the VM signs in to the real
Production account server and appears in that account's Personal Team. Step 9
removes it again.

**Accounts:** **A** is the owner (for example allen@aglit.ai); **B** is any
second account that A can invite.

**Before you start (unattended, not counted in the ten minutes):**

- The runtime build from master `fb4f109e8` in
  `~/.aglit-ai/local-builds/host-sunset-phase2-mac` has finished. Its receipt is
  `~/.aglit-ai/pipelines/release-artifacts/.package-operations-desktop-app/<id>/built-package-receipt.json`
  (the build log `/tmp/hsp2-build.log` names `<id>`).
- On Agle, from `~/Projects/monorepo`, run
  `node packages/host-app/scripts/start-mac-host.cjs --cli-setup --profile-id $(uuidgen | tr A-Z a-z)`
  and write down the profile id. In the Host window, create the mini computer
  and wait until its desktop shows. Then run
  `node packages/host-app/scripts/install-dev-mini-computer-runtime.cjs --profile-id <profile id> --build-receipt <receipt>`.

Do steps 1–8 once in Light appearance and once in Dark (System Settings →
Appearance on Agle and inside the VM). At each "Screenshot", save
Shift-Command-4 captures to the shared notes folder `phase2-screens/`.

1. **Sign in (account A, Google).** In the VM's Terminal, run `aglit init` and
   choose **Sign in with → Google**. *Shows:* the Google page in the VM's own
   browser, never in the Host window. If no page appears, the CLI prints the
   link to open. After sign-in the CLI shows **Aglit account: A**. Screenshot.
2. **Anywhere Access.** Let `aglit init` turn on Anywhere Access, or run
   `aglit enable`. *Shows:* no error about the Host owning enrolment; `aglit
   status --json` reports `enabled: true` and a `deviceId`. Write the id down.
3. **Identity survives a restart (B).** Stop and start the mini computer from
   the Host window, then run `aglit status --json` again. *Shows:* the same
   `deviceId`.
4. **Apple.** Run `aglit init`, choose **Use a different account**, then
   **Apple**, and sign in as A. *Shows:* Apple's page in the VM browser; after
   consent the CLI shows **Aglit account: A**. If the browser stays on Apple's
   page or reports an unknown `aglit-ai://` link, write down "Apple does not
   return inside a VM"; that is the open question from section C.
5. **Email code.** Run `aglit init` → **Use a different account** → **Email**
   → A's address, and type one wrong code first. *Shows:* "That code did not
   work. Check the code and try again." Then the right code signs in.
6. **Personal Team.** Open Teams in the VM's own Aglit window, and in
   console.aglit.ai on Agle. *Shows:* the VM in Personal Team under its own
   name ("Virtual Mac · employee · Mac"), not as the Host or as Agle.
   Screenshot.
7. **Create a team.** Click **Create a team** in the VM's own window. *Shows:*
   Managing computer preselected as "Virtual Mac · … (This computer)". If that
   computer shares accounts in Personal Team's model pool, a highlighted note
   says so. In console.aglit.ai nothing is preselected (a browser is not a
   computer). Name it "Phase 2 check" and create it. Screenshot the dialog and
   the new team.
8. **Invite and accept (account B).** In the VM run
   `aglit teams invite <B's email> --team <team id from aglit teams list>`, or
   use **Invite** on the team page. Sign in as B in a private browser window at
   console.aglit.ai and accept. *Shows:* B listed as a member, accepted.
   Screenshot.
9. **Clean up.** Delete "Phase 2 check". In the VM run `aglit disable`, then
   remove the VM computer from Personal Team in Teams. *Shows:* it is gone from
   Personal Team. Stop the dev Host.

Record the result of each step, with its screenshots, under this heading.
