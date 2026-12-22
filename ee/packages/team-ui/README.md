# @aglit-ai/ee-team-ui

Screens in the shared Console and desktop UI that only mean something once a
**second person** exists.

Licensed under the [Aglit Enterprise License](../../LICENSE).

| File | Screen |
| --- | --- |
| `TeamInvitationPage.tsx` | Opening an invitation link: join, decline or switch account |
| `use-team-invitations.ts`, `TeamRequestCard.tsx` | Invitations and ownership requests in Notifications |
| `teams-dialog/members.ts` | People, roles, invitations, ownership and removal in Teams |
| `teams-dialog/squads.ts` | Squads tab |
| `teams-dialog/ownership.ts`, `teams-dialog/leave.ts` | Owner change prompts and Leave team |
| `SessionParticipantsTab.tsx` | People invited to one chat |
| `invite-link.ts` | Invite link settings |
| `member-sessions.ts` | Every member's active sign-ins |
| `register.ts` | The extension object core reads |

The core side is [`packages/runtime-ui/src/edition`](../../../packages/runtime-ui/src/edition/index.ts).
Vite includes `register.ts` when this folder exists; `InvitationRoute.tsx` there loads
`TeamInvitationPage.tsx` on its own, because the website uses it too. Without it, Teams shows one
person's own computers and says that inviting people is not included.

Check it with `pnpm --dir ee/packages/team-ui run type-check`.
