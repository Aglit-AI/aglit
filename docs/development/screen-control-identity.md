# Screen Control permission identity

## Decision

Allen approved this architecture on November 13, 2026. Keep this decision as the
canonical permission-ownership contract. Do not split capture and input into
separate user-facing helper identities, rename the permission owner on releases,
or return permission ownership to the updatable CLI/Computer Use runtime without
an explicit new product decision from Allen.

One stable native **Aglit Screen Control** application per environment owns both
macOS Screen Recording and Accessibility. macOS still presents two independent
permission grants, in two System Settings panes; both identify the same app.

| Environment | Display name | Bundle identifier |
| --- | --- | --- |
| Production | Aglit Screen Control | `ai.aglit.screen-control` |
| Staging | Aglit Screen Control (Staging) | `ai.aglit.screen-control.staging` |
| Development | Aglit Screen Control (Dev) | `ai.aglit.screen-control.dev` |

Production must never append `(Prod)` or `(Production)`. Environment identities
remain isolated and must not reuse or transfer another environment's grants.
These identifiers and display names are release invariants, not versioned data.

## Ownership and updates

Aglit Computer Use remains the independently updatable application runtime and
CLI. Its process lifetime, npm version, application source revision and native
runtime generation must not define the Screen Control permission identity.
Route every protected capture and input operation through the stable native
Screen Control application. A cosmetic rename, matching labels on two different
apps, or requesting the parent application's grant does not satisfy this design.

Install Screen Control at a stable environment-specific location outside rotating
runtime generation directories. Keep its bundle identifier, Aglit signing team and
designated requirement stable. Ordinary CLI and application-code updates leave
the installed native permission owner intact. Verify signed application code at
the existing trusted update boundary; do not modify a sealed signed app bundle to
load an update or weaken Gatekeeper, authorization, approvals or signature checks.
Native Screen Control changes retain the normal native build/sign/release policy.

The production, Staging and Dev helpers use the configured Aglit publisher. Do not
ship a separate upstream Open Computer Use identity as a permission prerequisite.
Retain upstream source provenance, license notices and payload integrity when
integrating its implementation. Permission diagnostics must inspect the actual
running Screen Control owner, never an unrelated installed upstream app or a
cached grant for the parent runtime.

## Consent and migration

The move from the existing upstream input identity and screen-capture-helper
identity can require one explicit grant for each macOS permission. Never claim
those grants migrate automatically. Preserve old installations until the new
owner is verified, then retire obsolete task-owned helpers through their normal
lifecycle; do not reset unrelated permissions or edit the TCC database.

CLI initialization guides capture setup first, waits for the actual native
owner's detected Screen Recording grant, then guides control setup and waits for
its detected Accessibility grant. Cancellation stops setup. It must not advance,
enable remote access, or report success because a settings pane opened or because
another process has permission.

Stable identity is intended to preserve grants across routine updates; it does
not suppress macOS periodic capture reminders. Apple's restricted Persistent
Content Capture entitlement and its approval/profile requirements are separate.
Do not enable that entitlement without approval or promise reminder-free capture.
Notarization and Gatekeeper acceptance are also separate from TCC grant identity.

## Required release validation

Validate the exact signed app and original account/device: both permission panes
show the environment's Screen Control name; real capture and input run under
that owner; denied or revoked grants fail accurately; guided setup advances only
on detection and stops on cancellation. Repeat capture and input after an app
restart and after a real CLI/application update, checking unchanged bundle ID,
team and designated requirement and no new grant request. Native helper updates
require their own verification. Source tests, signature inspection and matching
names alone do not establish grant persistence.

This document records the approved target architecture, not a claim that an
installed release or the fleet has already adopted it.
