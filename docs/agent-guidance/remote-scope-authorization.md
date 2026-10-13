# Remote scope authorization

The Public API pre-dispatch boundary and standalone remote worker share `authorizeRemoteRequestScope`. A public session proves a viewer identity; employee, device and workspace identifiers only select routing context. Unauthorized employee documents and chat URLs return a metadata-free 403 before shell loading, bootstrap construction, bundled fallback or tunnel dispatch. Anonymous document requests retain the login handoff.

```mermaid
flowchart LR
  Request[Scoped request] --> Identity[Verified user or signed device principal]
  Identity --> Scope[Collect every path, query and resolution scope]
  Scope --> Policy[Current team access or unmanaged ownership/membership]
  Policy -->|denied or unavailable| Denial[Metadata-free error]
  Policy -->|authorized| Selection[Approved device set]
  Selection --> Bootstrap[Page, auth fallback or tunnel]
```

The scope collector validates all supplied IDs, including repeated query parameters, composite agents and lower-precedence aliases. Forwarded host and resolution headers are untrusted hints. Custom vanity hints require an active workspace vanity registration in the authoritative subdomain registry. Cookie parsing and implicit-target eligibility match the remote router; a collected alias that the router ignores cannot suppress authorization of the sticky cookie. Remote session mappings also pass current device authorization before dispatch.

Managed devices use current consistent team policy, including when an old owned-tunnel record still lists a revoked device. Unmanaged devices require the authenticated user's enabled ownership record or an authorized shared membership/domain record. Global records and deterministic aliases do not grant access. Workspace requests require the published workspace reference plus membership or access to an employee belonging to that workspace. Device lists, default selection and assistant/runtime fallback metadata use the approved device set.

Explicit login at the app root ignores its stale implicit device cookie, preserving a metadata-free login shell. Signed employee and managed-device principals keep the exact scope established by the existing signature boundary. Public session sync, health, branding and preflight exceptions keep their existing narrow contracts.

`packages/public-api/src/worker/security-remote-scope.test.ts` covers real parent and standalone routing with synthetic sessions and KV/team-policy bindings. Denial cases assert zero asset and tunnel calls; allowed cases inspect the emitted bootstrap and employee identity. The Node HTML fixture uses a DOM parser to apply the production shell callbacks.
