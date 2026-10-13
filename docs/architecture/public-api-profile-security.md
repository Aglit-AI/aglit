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

user-profile-security.test.ts exercises the real mounted profile router,
in-memory user storage and the real consolidated authentication middleware.
It checks blocked identity, billing and provider credential fields; all-or-none
rejection; invalid payloads; session authentication and CSRF; credential-free
responses; trusted internal updates; and model capability confinement.

Model bearer expiry requires a coordinated renewal change. The remote worker
mints one capability per proxied request. Desktop provider runs capture it,
then continuation and recovery requests can reuse it with no model-request
renewal path. The desktop local-dev signer also produces the same timestamp-free
format. This change confines the capability to model routes but does not invent
an expiry that would terminate active provider runs. A future bounded lifetime
must update both issuers and establish renewal at each model request, including
long-running continuation and recovery.
