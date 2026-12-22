# @aglit-ai/ee-team-api

Multi-person team features for the public-api Cloudflare Worker, under the
[Aglit Enterprise License](../../LICENSE).

The AGPL core (`packages/public-api`) never imports this package. It calls the
typed extension in `packages/public-api/src/worker/team-extension.ts`, which
`src/extension.ts` here fills. Without it, core answers
`403 {"code":"team_features_unavailable"}`.

| Path | What it holds |
| --- | --- |
| `src/people/` | Invitations, invite links and emails, acceptance, member roles, membership and removal, the team trial record |
| `src/ownership/` | Ownership transfer between two people |
| `src/squads/` | Squads and squad-shared chats |
| `src/relay/` | Access to another person's shared computers, delegator and viewer limits |
| `src/models/` | Model and account grants a team shares |
| `src/companies/` | Company members, join requests and shared proposals |
| `src/notifications.ts` | Notifications to other accepted members |

## Entries

- `src/public-api-worker.ts`: hosted Worker (`packages/public-api/wrangler.toml`
  and Dev). Registers the hosted edition, then loads core.
- `src/server-worker-entry.ts`: self-hosted server
  (`packages/server/scripts/build.cjs --edition ee`). Seats come from the license.

Both re-export every Durable Object class unchanged. Storage stays in core's
`TeamAccessState`, so records remain readable by either build.

Check it with `pnpm --dir ee/packages/team-api run type-check`.
