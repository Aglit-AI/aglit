# Public API profile and model capability boundaries

The authenticated profile update routes (PUT /api/users/me and the root
PUT /me compatibility route) accept only firstName and lastName.
Their authoritative request schema is PublicApiUpdateUserProfileRequest in
public-api.openapi.yaml. Unknown properties, non-object bodies, invalid JSON
and invalid field types or lengths receive 400. Validation happens before the
profile service reads or writes the stored user. Authentication and session
CSRF checks still happen at the consolidated middleware boundary.

UserInformationService.updatePublicProfile validates untrusted input and
passes a newly constructed profile update to the existing trusted updateUser
method. Billing, verified identity and OAuth flows continue to use updateUser
internally. Never forward request JSON into that trusted contract.
The public update response explicitly projects the OpenAPI profile fields,
including name, email, public user ID and picture compatibility fields; it does
not serialize stored OAuth credentials or subscription identifiers.

A delegated aglit_model_proxy_v1 bearer authenticates only the public
/api/models/ service paths and supported model methods. The route check runs
before a cached authentication context can be reused, so a model capability
cannot grant account, device, company, push or subscription access. Malformed
token encodings and identities fail closed.

~~~mermaid
flowchart TD
    Request[Public HTTP request] --> Auth[Consolidated authentication and CSRF]
    Auth --> Model{Model capability?}
    Model -->|Non-model path| Deny[403 before handler]
    Model -->|Profile session| Profile[Strict public profile validation]
    Profile -->|Invalid or unknown field| Bad[400 before profile service reads or writes]
    Profile -->|Allowed names| Trusted[Trusted user persistence]
    Trusted --> Projection[Public profile response projection]
    Model -->|Model path| Models[Existing model authorization and proxy]
~~~

## Validation and remaining token lifetime boundary

In Staging, use a scoped account to verify that profile edits work and that a request mixing an allowed field with a protected field changes neither.

Model bearer expiry requires a coordinated renewal change. The remote worker
mints one capability per proxied request. Desktop provider runs capture it,
then continuation and recovery requests can reuse it with no model-request
renewal path. The desktop local-dev signer also produces the same timestamp-free
format. This change confines the capability to model routes but does not invent
an expiry that would terminate active provider runs. A future bounded lifetime
must update both issuers and establish renewal at each model request, including
long-running continuation and recovery.

## Shared computers and team administration

Aglit issues signed account sessions for two kinds of principals. The principal
is established during sign-in, covered by the session signature, and preserved
when the session is renewed. A browser can hold either kind of session.

| Principal | How it is issued | Team permissions |
| --- | --- | --- |
| Human | A fresh Aglit account sign-in in a browser or personal mobile client | An authenticated admin can manage the team. The server checks current team authority for each protected action. |
| Computer | Aglit account sign-in on a computer, using that computer's registered identity | The computer can operate within its existing device permissions. Its credential cannot create a team, invite people, change team membership or approve a computer transfer. |

Ordinary Desktop sign-in uses the identity provider to authenticate the account.
The public API issues an Aglit session scoped to the computer, and Desktop saves
that session in its local Aglit sign-in record. Ordinary sign-in does not return
Google access or refresh tokens to Desktop. An explicit **Connect Google
Workspace** operation can return integration credentials. A Google account
signed into a browser on the computer is also a separate session.

The Public API checks for a signed, non-impersonated human session before
checking team permissions on protected writes. An unscoped legacy Aglit session
or an OAuth provider bearer alone cannot authorize those writes. A computer can
request transfer of its own identity, and the source team's authorized human
admin must approve it. The shared machine may still provide full computer access
to people whom a team has authorized under its device access policy.

`aglit console` opens the selected computer and employee URL. The Console
handoff keeps the computer principal. The relay limits that session’s device
picker and requests to the currently enrolled computer in the verified session.
Connecting to the computer still follows its own
device-verification policy. The device's verification code does not grant
team administration.

### Existing sign-ins and shared browsers

The upgrade does not erase previously stored credentials or browser sessions.
Switching accounts can leave inactive credential records in Desktop storage.
On an upgraded computer, sign out of the affected account from Desktop and
sign back in through ordinary computer sign-in. Desktop sign-out removes the
stored records for the account being signed out. Other accounts in Desktop,
personal accounts in shared browsers, and unwanted integrations each need
their own sign-out or disconnect action.
If a provider credential or a personal browser session may already have been
copied, revoke it from the relevant account or session controls. Switching the
local Aglit sign-in does not revoke copies elsewhere.

### Staging acceptance

Check the deployed Staging Public API and confirm the installed Desktop build
includes computer-scoped sign-in. Use a disposable team and a fresh normal
sign-in for each principal. Keep credentials out of logs and screenshots.

1. Sign into the updated Desktop with Google. Confirm the sign-in response and
   persisted Aglit sign-in contain a computer-scoped session and no Google
   access or refresh token. Restart the client and confirm that session resumes.
2. Open the expected computer and employee through the CLI. Confirm the
   handed-off Console session is still computer-scoped. Verify that both the
   Desktop session and its Console session get `403` with
   `human_team_session_required` when they attempt team setup or an invitation.
3. Sign into the Staging web Console independently as the disposable team's
   admin. Send a test invitation and read it back as pending. Confirm a human
   without that team's authority is denied. Remove the disposable test data.

Implementation entry points include the [Desktop OAuth router](../../packages/desktop-app/api/src/routers/user-oauth-router.ts),
[session authorization](../../packages/public-api/src/services/authorization-service.ts),
[Public API team gate](../../packages/public-api/src/worker/team-management-access.ts)
and [account sign-in and Console handoff](../../packages/public-api/src/worker/user-management-worker.ts).
