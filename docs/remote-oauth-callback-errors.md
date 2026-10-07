# Remote OAuth callback failures

The hosted remote app must finish its OAuth callback before resolving devices and
workspaces. A callback failure (provider error, missing parameters, invalid state,
or failed exchange) does not establish public authentication. Keep that specific
failure visible and block automatic workspace bootstrap and background/retry auth
checks. A successful normal login clears the failure guard and follows the existing
authorization path. The guard grants no device or workspace access.

The callback error page offers **Sign in again**, rather than a connection retry
that cannot authenticate. Only the user's recovery action opens the existing normal
homepage sign-in entry, with a clean console root as its return route. Never carry
the failed callback's query or fragment into that destination or replay its OAuth
code. Until normal authentication succeeds, the specific failure remains visible
and protected device checks remain blocked. Other errors retain Retry connection.

```mermaid
flowchart LR
  Callback --> Validation
  Validation -->|failure| Error[Keep callback error]
  Validation -->|valid| Exchange
  Exchange -->|failure| Error
  Exchange -->|success| Bootstrap[Existing authorized device/workspace bootstrap]
  Error --> Hold[No automatic device lookup]
  Error -->|User selects Sign in again| SignIn[Normal homepage login]
  SignIn -->|New callback| Validation
```

AGLI-2643's original owned browser tab showed `/oauth/callback`, with `code` and
`state` query keys present (values unread), and a recorded
`/api/users/me/devices` fetch returning 401. Resource Timing contained no
`/api/users/create-with-oauth` record or workspace-reference result; absence does
not prove the exchange never ran. The served app chunk `FvPYf5OJ2.js` contains the
callback exchange handler. The specific live validation/exchange failure remains
unverified. Do not infer missing membership or replay a login from this evidence.

The reproduced source defect is separate: clearing callback-pending on failure
previously triggered device bootstrap and overwrote the specific sign-in error
with "Unable to resolve a remote workspace for this account." The behavioral
regression runs the extracted production bootstrap effect with synthetic callback
failure, successful completion and mobile-readiness transitions. Before the guard,
the failure case issued two device checks; after it, none occur and the original
error survives.

Canonical task: `59cf906c-b735-4d88-8d67-c8df8372a036`; original run/session:
`f131910f-d6e1-4d30-96ca-056c5ffe8f97`; tab `694859763`. Read-only metadata proof:
`e2cb78e2-72dd-4dd8-888a-a95519ddcb0f`; screenshot capture:
`2eb3891b-8c56-403b-93dc-212e3d92b43d`. No live login, grant, membership, invitation
or deployment is part of this source correction.
