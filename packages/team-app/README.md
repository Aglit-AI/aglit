# Teams app

`src/` owns the responsive frontend for https://teams.aglit.ai. The Public API
Worker authenticates every request; current accepted administrators manage their
own teams and invitations. No email address has a global directory override.

`@aglit-ai/shared-ui/management` owns the common page shell, theme, buttons,
dialogs and status badges; each app retains its own layout and controller.
Generated `public-api-client/generated-routes` supplies API URLs.

Build the renderer module with `pnpm run build:module` after types,
public-api-client and `shared-ui build:management`. Public API prerequisites
perform this sequence;
the workspace development supervisor also watches the frontend packages.
The Worker consumes the compiled `dist` entry, preserving its TypeScript source
boundary and nonce/CSP behavior.

Teams are created from a signed-in computer with `aglit team --name "Team name"`.
The CLI reads the installed local workspace and assistant, then associates the
account-owned computer with the team. This requires no authored repository
records, hosted workspace registration, email-domain allowlist or private-key
provisioning. Public keys are enrolled automatically with the account; private
keys stay on the original computer. `aglit teams --open` opens team management.

## Invitations

Submitting the email form adds the person and sends the invitation in the same
request. The list shows Person, Acceptance and Actions; pending members have a
Resend button. Delivery failures appear in the page message, rather than a
separate sent-status column. Entering an existing pending email also resends it.

The revision-bound `resend_invitation` operation requires accepted admin access,
preserves the invitation ID and acceptance link, and rejects an active delivery.
An explicit resend can recover an older unsent, failed or uncertain attempt.
The existing atomic delivery claim and attempt-bound completion remain in place.
Adding or resending never accepts the invitation or grants team access.

```mermaid
flowchart LR
  Shared[shared-ui management] --> Teams[team-app renderer]
  Shared --> Pipeline[pipeline-app renderer]
  Auth[Public API authentication] --> Teams
  Auth --> Pipeline
  Teams --> API[Scoped team API]
  API --> Read[Fresh accepted-member authorization]
  Read --> Policy[Durable team policy]
  API --> Write[Fresh accepted-admin authorization]
  Write --> Policy
  Policy --> Claim[Atomic invitation delivery claim]
  Claim --> Gmail[Send invitation email]
  Gmail --> Result[Persist attempt delivery result]
```

`pnpm run build` delegates to Public API build, which includes this renderer
through `build:module` and creates the Worker artifacts that serve it.
`pnpm run deploy` delegates to Public API deploy and delivers those artifacts.

## Authentication and authorization

The consolidated public Worker authenticates every Teams page and API request
before rendering the shell or dispatching to team storage. The management
boundary accepts only a verified human OAuth or persisted session principal
with matching actor/subject identities. Impersonation, model/device tokens,
claimed email headers and caller-supplied roles cannot grant management access.
Session writes retain CSRF validation and require a same-origin request.

Definitions are persisted in the existing TeamAccessState namespace. Indexed
account, device and candidate-email lookups discover teams; discovery never
grants access. Every operation checks the current durable membership policy.
Pending invitations permit account creation but do not expose computers.
Accepted invitations grant access; revocation takes effect on the next request.
Existing accounts can continue signing in after leaving a team. Email-code
request and verification accept any valid email address, independently of
enterprise membership or provider; only new-account creation requires an invitation.

The snapshot is bounded to 100 teams and three concurrent policy reads. Failed
reads remain visible through `partial`; authorization decisions are not cached.
The static deployment inventory remains an operations-only original-host map,
not a source of account ownership, team membership or device signing keys.
Existing policies and public-key pins must be migrated before a production
cutover; this source change does not migrate production data or delete secrets.

## Continuous delivery

Teams ships as part of the `@aglit-ai/public-api` package release, through the
active package CD queue shown on `https://pipelines.aglit.ai/team-app`.
`public-api` declares `team-app` as a workspace dependency, so recursive package
change detection includes Teams source and its dependencies. The public API
prerequisite build compiles `team-app build:module`; its Nx inputs include
dependency source and its cached outputs include `team-app/dist`. The Worker
imports that compiled renderer, so frontend and authorization changes ship
together from the same committed revision.

The package queue follows integrated `master`, installs the selected dependency
closure, builds it, and observes the public API deployment progression gate
immediately before publishing. The deploy command verifies the clean integrated
source, uploads the built Worker artifacts and verifies hosted UI asset hashes
before returning success. A build/upload/verification failure cannot advance the
deployed commit. The current package release and its deployed commit are the
delivery signal; the historical Pipeline controls below it do not govern the
active package queue. No separate Teams deployment or desktop rollout is needed.
