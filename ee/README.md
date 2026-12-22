# `ee/`: Aglit team features

> The team code is moving here in steps. The cloud API has moved; the desktop app and
> shared UI pieces follow. See "Packages" below.

Everything in `ee/` is under the **Aglit Enterprise License** ([`LICENSE`](./LICENSE)),
a commercial, source-available license. The rest of the repository is
Aglit License, with the CLI, SDK and SDK support packages under Apache-2.0 (see the
root [`LICENSE`](../LICENSE)).

## What belongs here

Code that exists only because more than one person uses Aglit together:

- **Seats**: seat counts, seat assignment, seat enforcement, the team trial
  timer, and license-key checks for self-hosted installations.
- **Invites**: inviting people to a team, accepting and revoking invites.
- **Team management**: creating and administering teams, membership, shared
  team computers, projects and resources.
- **Roles and permissions** between people: admin/member roles, per-person
  access to shared devices, projects and approvals.
- Other features whose value depends on multiple people (shared
  notifications, cross-person task assignment and similar), as decided case
  by case.

## What does not belong here

- Anything a single person needs to use Aglit fully on their own devices.
  **The core must build and run as a complete single-person product
  without `ee/`.** Core code must not import from `ee/`; `ee/` may depend on
  the core.
- The CLI, SDK and their support packages (Apache-2.0).
- Security fixes and data-safety code, which stay in the core.

## Using it

- **Free:** one person on up to five devices, hosted or self-hosted.
- **Teams:** a second person starts a 30-day team trial; after that, every
  person needs a seat: a subscription on Aglit's hosted service, or a license
  key on a self-hosted installation.
- **Agents don't need seats.** AI agents, service accounts and automations
  count toward the person or team that directs them.

Contact licensing@aglit.ai for seats or self-host license keys.

## Packages

Core reads everything here only through
[`packages/edition-spi`](../packages/edition-spi/README.md), whose defaults are
the free tier. `ee/` code is loaded by separate entry points, so the core builds
and runs with this directory deleted.

| Package | What it holds |
| --- | --- |
| [`packages/edition`](./packages/edition/README.md) | The seat, trial and self-host license policy |
| [`packages/team-api`](./packages/team-api/README.md) | Cloud API: invitations, membership, roles, ownership transfer, squads, teammate computer access, shared model grants |

## Contributing

Contributions to `ee/` follow [`CONTRIBUTING.md`](../CONTRIBUTING.md) and
require the [CLA](../CLA.md), as for the rest of the repository.
