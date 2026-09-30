# Unmanaged local employee setup

The responsive `UnmanagedEmployeeSetup` form in `@aglit-ai/shared-ui` is intended for the host Electron web shell and web/mobile-sized viewports. It does not start a guest, publish a device, create an invitation, or grant access by itself. The host supplies its authenticated requester email and registered hardware display name separately from the employee display name. The form emits a typed draft to an authenticated configuration caller. A separate owner-scoped service must validate and persist it through an OpenAPI-generated client before host lifecycle may start the local guest.

```mermaid
sequenceDiagram
  participant Owner as Authenticated owner
  participant UI as Shared setup UI
  participant Host as Host setup caller
  participant API as Authenticated configuration API
  participant VM as Local guest lifecycle
  Owner->>UI: Choose isolated guest (default) or explicit host test mode
  Owner->>UI: Enter employee name and configuration
  UI->>Host: onSubmit(typed local draft)
  Host->>API: Validate and save local configuration
  API-->>Host: Saved configuration
  alt Isolated VM selected
    Host->>VM: Start provisioned guest explicitly
    VM-->>Host: Guest status
  else Host test selected and local-only state verified
    Host->>Host: Keep existing host runtime active
  end
  Host-->>UI: Report success or error
```

The `executionTarget` defaults to `vm`; `host-test` is an explicit non-isolated option for the existing Mac runtime and carries a visible warning. Host-test submission remains unavailable unless the host verifies its local runtime and that Anywhere Access is off; switching VM execution mode does not change existing host remote-access settings. No mode silently falls back to the other, and the form only records intent—it does not switch the runtime. The invited addresses represent configuration intent, not permissions or invitations. Existing authentication and authorization middleware must decide any later grants. The new VM setup remains local-only with Anywhere Access off and requires a separate explicit action to publish. The form never asks for or handles plaintext credentials; selection of existing vault entries is disabled pending a typed authenticated per-entry grant contract. Shared folders are hidden unless the host supplies a native folder chooser; users cannot enter arbitrary paths in the form. Skill files remain in memory for the host import flow and must not be serialized into a JSON setup request. The host must validate file types, paths, ownership, and import limits. Website restrictions are deferred.

The current `window.electronAPI.vmExecution` contract only exposes ephemeral local/remote mode and guest status; it does not persist any setup fields. Do not call `switchMode` as a substitute for saving configuration. The host integration must use generated OpenAPI clients for the new owner-scoped configuration route and preserve the existing managed employee flow. Until that API and the authenticated host-shell mount exist, this component is a presentation and typed draft boundary, not a completed setup journey.
