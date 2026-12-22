# @aglit-ai/ee-edition

The team edition policy, under the [Aglit Enterprise License](../../LICENSE).
Core code never imports this package; it reads the policy through
[`@aglit-ai/edition-spi`](../../../packages/edition-spi/README.md). An `ee/`
entry point registers it before core modules serve requests.

| Rule | Where |
| --- | --- |
| Free: one person on up to five computers | `canAddPerson` / `canAddDevice` (`free_tier`) |
| The second accepted person starts a 30-day team trial | `canAddPerson` returns `startsTrial` |
| After the trial, every person needs a seat | `team_seats_required`; extra members become `read_only` (`memberAccess`) |
| Teams that already had two people at the cut-over | `grandfathered` (set by the caller from a stored fact) |
| Hosted seats | `team.seats`, read by the caller from the team's subscription record |
| Self-hosted seats and features | a verified v2 license (`seats`, `features`, `edition: "ee"`) |

- `registerHostedEdition()`: Aglit's hosted service. Used by
  `ee/packages/team-api/src/worker-entry.ts`.
- `registerSelfHostedEdition(readLicense)`: `@aglit-ai/server` built with
  `--edition ee`. Claims are read on every decision, so a renewed or lapsed
  license takes effect without a restart.

Limits only log until a separately approved Production deploy turns enforcement
on (`LIMIT_ENFORCEMENT` in edition-spi).

The package has no dependencies and is imported by relative path, so adding it
does not change the lockfile. Check it with `pnpm --dir ee/packages/edition run type-check`.
