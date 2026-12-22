# `ee/`: Aglit team features

Everything in `ee/` is under the **Aglit Enterprise License** ([`LICENSE`](./LICENSE)),
a commercial, source-available license. The rest of the repository is
AGPL-3.0-only, with the CLI, SDK and SDK support packages under Apache-2.0 (see the
root [`LICENSE`](../LICENSE)).

## What belongs here

Code that only does something once a **second person** exists:

- **Invitations**: inviting people, invite links, accepting and declining.
- **Membership**: member roles, removing people, leaving, ownership transfer
  between people.
- **Restricted access**: the Delegator and Viewer roles, and a teammate's access
  to a computer, simulator, project chat or single chat.
- **Squads**, and notifications one person gets about another person's chats.
- **Shared model accounts**: granting models from one person's accounts to
  teammates.
- **Seats**: the seat, trial and self-host license policy. Nothing is billed or
  enforced yet: limits are only logged.

## What does not belong here

- Anything one person needs to use Aglit fully on their own devices. **The AGPL
  core builds and runs as a complete single-person product without `ee/`.**
  A "team" in the core is a group of one person's own computers: creating and
  naming it, adding computers, projects, passwords and device security stay
  there. So does the plain display of who owns or belongs to a team.
- Checks that refuse access, such as the watch-only check, and all security and
  data-safety code. Without `ee/` they refuse everyone but the owner.
- Reading stored team data, so a computer can move between builds safely.
- The CLI, SDK and their support packages (Apache-2.0).

Core never depends on `ee/`. Four optional loaders name it, and each one yields
the core product when this folder is absent. They are listed in
[`packages/edition-spi`](../packages/edition-spi/README.md). `ee/` may depend on
the core.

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
the free tier, so the core builds and runs with this directory deleted.

| Package | What it holds |
| --- | --- |
| [`packages/edition`](./packages/edition/README.md) | The seat, trial and self-host license policy |
| [`packages/team-api`](./packages/team-api/README.md) | Cloud API: invitations, membership, roles, ownership transfer, squads, teammate computer access, shared model grants |
| [`packages/team-desktop`](./packages/team-desktop/README.md) | Desktop app: member removal, invite-link policy, restricted roles, shared simulators, member project chats, chat participants, squad rosters, team model host |
| [`packages/team-ui`](./packages/team-ui/README.md) | Console and desktop UI: invitations, members, roles, squads, ownership, invite link, chat participants, member sign-ins |
| [`packages/team-mobile`](./packages/team-mobile/README.md) | Phone app: opening and answering an invitation |

## Contributing

Contributions to `ee/` follow [`CONTRIBUTING.md`](../CONTRIBUTING.md) and
require the [CLA](../CLA.md), as for the rest of the repository.
