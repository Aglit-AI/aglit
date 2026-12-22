# @aglit-ai/ee-team-desktop

What an Aglit computer does only when **another person** uses it. One person's
own computers never load anything from here.

Licensed under the [Aglit Enterprise License](../../LICENSE).

| File | Feature |
| --- | --- |
| `invite-link.ts` | Mirrors the team's signed invite-link policy onto the computer |
| `member-removal.ts` | Ends the sessions of people removed from the team |
| `restricted-tool-request.ts` | Read-only tools for the Delegator and Viewer roles |
| `project-chat-access.ts` | Lets a member start a chat in a shared team project |
| `shared-simulator.ts` | Shows teammates the simulators the owner shares |
| `model-pool-host.ts` | Serves a team's model requests from this computer's shared accounts |
| `squad-roster.ts` | Reads who shares a squad with the person who started a chat |
| `chat-participants.ts` | Shares one chat with another person |
| `register.ts` | Registers the above as the `desktop` edition extension |

The core side is [`packages/desktop-app/api/src/edition`](../../../packages/desktop-app/api/src/edition/index.ts).
It loads `register.ts` once at startup when the folder exists. Without it, the
app runs for one person and refuses requests from anyone else.

Check it with `pnpm --dir ee/packages/team-desktop run type-check`.
