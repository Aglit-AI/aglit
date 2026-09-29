# Unmanaged local employee setup

The responsive `UnmanagedEmployeeSetup` form in `@aglit-ai/shared-ui` is intended for the host Electron web shell and web/mobile-sized viewports. It does not start a guest, publish a device, create an invitation, or grant access by itself. The host supplies its authenticated requester email and registered hardware display name separately from the employee display name. The form emits a typed draft to an authenticated caller; the lifecycle owner validates and persists it through an OpenAPI-generated client before starting the local guest.

```mermaid
sequenceDiagram
  participant Owner as Authenticated owner
  participant UI as Shared setup UI
  participant Host as Host lifecycle caller
  participant API as Authenticated setup API
  Owner->>UI: Enter employee name and configuration
  UI->>Host: onSubmit(typed local draft)
  Host->>API: Validate and save local configuration
  API-->>Host: Saved local guest status
  Host-->>UI: Report success or error
```

The invited addresses represent configuration intent, not permissions or invitations. Existing authentication and authorization middleware must decide any later grants. Anywhere Access remains off and requires a separate explicit action. The form never asks for or handles plaintext credentials; selection of existing vault entries is disabled pending a typed authenticated per-entry grant contract. Shared folders are hidden unless the host supplies a native folder chooser; users cannot enter arbitrary paths in the form. Skill files remain in memory for the host import flow and must not be serialized into a JSON setup request. The host must validate file types, paths, ownership, and import limits. Website restrictions are deferred.

The host integration must use generated OpenAPI clients for any new setup/lifecycle route and preserve the existing managed employee flow. Until that API is available, this component is a presentation and typed draft boundary, not a completed setup journey.
