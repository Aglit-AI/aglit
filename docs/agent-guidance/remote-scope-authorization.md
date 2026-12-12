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

In Staging, verify that a denied remote scope cannot select a device tunnel and that an allowed scope opens the intended employee's device.

## Team roles

Admin manages the team and controls computers. Operator controls computers. Delegator reads team activity and can start a chat with one opening text message. Viewer reads team activity. Only accepted legacy members listed as initial administrators migrate to Admin. Other legacy members and pending legacy invitations default to Operator. Already assigned roles stay in place. Named invitations and invite links default to Operator. Only named invitations can grant Admin. The owning account remains an Admin.

Reducing an accepted member's role records a cutoff for earlier device grants. Membership stays active at the new role. Each computer applies the cutoff when it syncs, so saving the role alone does not confirm a disconnect.

The desktop checks for cutoffs on the maintenance tick while a member has a pending pairing, an open HTTP response or a live desktop. A failed cleanup leaves the cutoff pending for retry while other members' cleanups continue. In the local client-key journal, `account_revoked` records the session update. Check `account_cleanup` for the outcome after the local handlers settle. Neither event establishes the last input accepted or frame delivered to the client.

The Worker returns the role from the existing request-scoped device membership lookup. Delegator and Viewer requests reach the device only on admitted routes. The existing Worker signature covers the restricted role as well as the request identity and body. The desktop reads that claim only after signature verification and allows the restricted account's exact tool action before dispatch. Tool inputs remain end-to-end encrypted.

The existing chat initializer binds a Delegator's new chat to the authenticated account and disables requester-controlled execution options. The chat send handler accepts one opening text message for that binding. Viewer cannot initialize a chat or send a message. Agent work continues through the configured agent and its existing execution and approval policy. Direct human role checks do not convert provider-managed tools into a sandbox.
