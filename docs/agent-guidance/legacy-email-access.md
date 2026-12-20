# Established email-code accounts and team access

Established email-code accounts keep their original identity and use normal email-code sign-in. An account's age or a historical literal email rule does not grant current team access.

The scoped legacy restoration introduced on October 19, 2026 was retired by the subsequent team-access changes. The current policy removes retired email rules and per-device grants during policy operations. An existing explicit invitation remains pending; a retired grant without an invitation is revoked. The older restoration helper and migration endpoint no longer exist.

Restore intended access through the existing invitation and acceptance flow:

1. An accepted administrator reads the team's current access revision and invites the exact existing account email through the normal team access controls.
2. The recipient signs in using that same existing account and explicitly accepts the invitation.
3. Verify the team appears in the recipient's authenticated team catalog, its intended computers are accessible, and unrelated teams remain forbidden.

The revision-bound management API is `POST /api/team/access` with `action: "invite"`, `teamId`, `expectedRevision`, and `email`. Recipient acceptance is `POST /api/companies/teams/:teamId/accept` with an empty body, authenticated as the invited recipient. The server rechecks administrator authority and the recipient's explicit invitation.

For a new address only, the signed-in owner `allen@aglit.ai` can choose **Invite person → Admin → Add admin directly** on a team they own and administer. Confirm the exact address and team. This separate revision-bound `add_admin` action records an audited active membership without sending an invitation. The recipient signs in with that verified address. Device verification still follows the team's security settings. Existing invitations, revoked memberships, and role changes use the normal controls.

App Review account instructions are maintained in [the internal App Review README](../app-review/README.md). Do not recreate accounts, grant database access directly, restore retired rules, or bypass pending or revoked membership. An intentionally empty account must remain without team devices unless separately invited.

## Internal team CLI

On Agle, use the same environment for inventory and review. Use the computer ID from the team listing for transfers. VM IDs belong to the local host and cannot substitute for enrolled computer IDs.

```sh
node scripts/admin/team.cjs --env production teams
node scripts/admin/team.cjs --env production vms
node scripts/admin/team.cjs --env production add-admin --team TEAM_ID --email person@example.org
node scripts/admin/team.cjs --env production device-2fa --team TEAM_ID --require off
node scripts/admin/team.cjs --env production transfer --team TEAM_ID --device COMPUTER_ID
```

Inventory uses the installed CLI and defaults to Staging. The three review commands require an explicit environment. They print a link, or open it on a Mac with `--open`. Use a signed-in browser. The link includes the proposed address or device ID, so keep it private. Review the team and recipient in the Console before confirming. The Security panel displays the current setting and still requires device approval to change it. Transfer opens a computer lookup. VM inventory does not stop or erase guests.
