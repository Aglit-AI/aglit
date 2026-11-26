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
