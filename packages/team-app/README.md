# Teams app

`src/` owns the responsive frontend for https://team.aglit.ai. The existing public
API Worker authenticates each page/API request. Accepted team admins see their
teams; the verified `allen@aglit.ai` account additionally has the backend
platform directory monitoring permission and can inspect every centrally
registered managed team and its member email addresses. Invitations, acceptance, revisions
and team-wide permissions remain in the backend. This package creates no new
public routes or static fallback.

`@aglit-ai/shared-ui/management` owns the common page shell, theme, buttons,
dialogs and status badges; each app retains its own layout and controller.
Generated `public-api-client/generated-routes` supplies API URLs.

Build the renderer module with `pnpm run build:module` after types,
public-api-client and `shared-ui build:management`. Public API prerequisites
perform this sequence;
the workspace development supervisor also watches the frontend packages.
The Worker consumes the compiled `dist` entry, preserving its TypeScript source
boundary and nonce/CSP behavior.

Team definitions remain simple JSON at
`packages/pipeline-app/workspaces/aglit/src/workspace.json`. Human grants and
invitation status are live backend policy, never editable client configuration.

```mermaid
flowchart LR
  Shared[shared-ui management] --> Teams[team-app renderer]
  Shared --> Pipeline[pipeline-app renderer]
  Auth[Public API authentication] --> Teams
  Auth --> Pipeline
  Teams --> API[Scoped team API]
  API --> Read[Fresh admin or directory-monitor authorization]
  Read --> Policy[Durable team policy]
  Read --> Audit[Monitor read audit]
  API --> Write[Fresh accepted-admin authorization]
  Write --> Policy
```

`pnpm run build` delegates to Public API build, which includes this renderer
through `build:module` and creates the Worker artifacts that serve it.
`pnpm run deploy` delegates to Public API deploy and delivers those artifacts.

## Authentication and authorization

The consolidated public Worker authenticates every Teams page and API request
before rendering the shell or dispatching to team storage. The management
boundary accepts only a verified human OAuth or persisted session principal
with matching actor/subject identities. Impersonation, model/device tokens,
claimed email headers and caller-supplied roles cannot grant monitoring access.
Session writes retain CSRF validation and require a same-origin request.

`team-directory-permissions.ts` owns the exact normalized account permission.
It applies only to private `inspect_access` reads; the durable team policy
independently checks it before returning metadata and records `monitor_directory`
in its existing `access-audit:v1` namespace. Each record includes the authenticated
actor email, company/team, policy revision and timestamp, without copying the roster.
Audit failure fails the read. Reads do not create team membership or increment
the policy revision merely for audit storage.

The snapshot reports `canMonitorAllTeams`; each team reports `companyId` and
`canManage` derived from fresh accepted admin membership. The frontend shows
read-only badges and hides invitation/revocation controls where `canManage`
is false. The backend independently rejects writes without that membership,
including direct API calls by the monitor. Existing legitimate team admins
retain their normal management authority.

Monitoring grants no device/agent/chat access, notification entitlement,
invitation acceptance or mailbox-message access. Pending, revoked or absent
membership grants no extra authority. Coverage remains `managed_teams`, bounded
to 100 catalog entries with three concurrent policy reads. Unsynchronized
customer installations are explicitly outside this directory. Failed policy
reads remain visible through `partial`; permissions are never cached.
