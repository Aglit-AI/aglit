# Unmanaged local employee setup

The responsive `UnmanagedEmployeeSetup` form in `@aglit-ai/shared-ui` is intended for the host Electron web shell and web/mobile-sized viewports. It does not start a guest, publish a device, create an invitation, or grant access by itself. The host supplies its authenticated requester email and registered hardware display name separately from the employee display name. Virtual Machine and On Device emit the same typed draft to an authenticated configuration caller. A separate owner-scoped service must validate and persist it through an OpenAPI-generated client before host lifecycle may start the local guest or use the host runtime. None is a sign-in/connect-existing-devices choice and never emits a local setup draft.

```mermaid
sequenceDiagram
  participant Owner as Authenticated owner
  participant UI as Shared setup UI
  participant Host as Host setup caller
  participant Vault as Owner-scoped vault
  participant API as Authenticated configuration API
  participant VM as Local guest lifecycle
  Owner->>UI: Choose Virtual Machine (default), On Device, or None
  alt None selected
    UI->>Host: onConnectExistingDevices()
    Host-->>Owner: Sign in and connect owned devices only
  else Local employee selected
    Owner->>UI: Enter employee name and configuration
    Host->>Vault: List protected accounts for authenticated owner
    Vault-->>UI: Account references and registered models only
    Owner->>UI: Add/remove account references; select model override
    UI->>Host: onSubmit(typed local draft)
    Host->>Vault: Revalidate account ownership and model registration
    Host->>API: Validate and save local configuration
    API-->>Host: Saved configuration
    alt Virtual Machine selected
      Host->>VM: Start provisioned guest explicitly
      VM-->>Host: Guest status
    else On Device selected and local-only state verified
      Host->>Host: Keep existing host runtime active
    end
  end
  Host-->>UI: Report success or error
```

The device choice defaults to `vm`; `host` is explicit, non-isolated, and carries a visible warning. On Device submission remains unavailable unless the host verifies its local runtime and that Anywhere Access is off; switching VM execution mode does not change existing host remote-access settings. Neither local mode silently falls back to the other. `none` only calls an explicit sign-in/connect handler if supplied and must not invoke local setup persistence or guest lifecycle. The invited addresses represent configuration intent, not permissions or invitations. Existing authentication and authorization middleware must decide any later grants. The new VM setup remains local-only with Anywhere Access off and requires a separate explicit action to publish. Shared folders are hidden unless the host supplies a native folder chooser; users cannot enter arbitrary paths in the form. Skill files remain in memory for the host import flow and must not be serialized into a JSON setup request. The host must validate file types, paths, ownership, and import limits. Website restrictions are deferred.

Provider setup accepts only owner-scoped vault entry references supplied by the host. The UI can select multiple Codex or Grok accounts and remove them from the pending setup without deleting vault entries; it never accepts a token or runs provider OAuth. Codex execution goes through the authenticated Aglit local gateway. Claude is not offered until supported. Model options are the intersection of the selected owner account references' registered models, the host's offered models, and the canonical provider catalog. The default is the current `DEFAULT_AGLIT_MODEL` when a selected Codex account offers it, otherwise the first supported Codex model; an explicit selection overrides it. If only Grok is registered, its supported `grok-4.6` is the default; otherwise the first available registered model is used. The host must verify owner binding, active account registration, model availability, and authorized configuration persistence again on submission—UI filtering is not an authorization boundary. `configurationAvailable` defaults to false and must not be inferred from account IDs or fixture data; it keeps submission disabled until the authenticated vault and setup backend are operational. Never persist plaintext credentials or a draft as a substitute for a protected vault binding.

The local desktop shell mounts the form at `/setup/local-employee` through an authenticated sidebar entry. It uses the resolved local sign-in email, reads the typed local model account metadata endpoint, and does not display unverified account references: that endpoint lacks owner-vault binding and account labels. It deliberately uses the neutral device label “This computer” until verified hardware metadata is available. `configurationAvailable` and On Device readiness remain false; no submit, sign-in, persistence, VM start, inference, or publishing callback is wired. The OAuth-protected `/user/settings/local-guest` GET/PUT route stores intent but does not establish runtime capability, and this page never invokes its PUT. The current `window.electronAPI.vmExecution` contract only exposes ephemeral local/remote mode and guest status; it does not persist any setup fields. Do not call `switchMode` as a substitute for saving configuration. A verified owner-bound vault contract and host capability/status contract are required before activating setup. This mount is an inspectable, fail-closed presentation boundary, not a completed setup journey.

The customer production composition now mounts the existing protected account router. Native account storage is initialized lazily after an authorized request, using Electron safeStorage and the existing encrypted account vault. Only a newly created private key directory can create its first key; an existing directory with a missing/damaged key fails closed instead of replacing account custody. Runtime checks run for each vault access, and shutdown disposes login custody and clears the key buffer. No renderer receives a key or provider-login completion capability. The setup account metadata reader uses the canonical desktop API bridge instead of a bare fetch that omitted required native authorization. Its owned setup-window IPC read is allowlisted, resolves the persisted owner and rechecks the live lease before returning account references. Provider-login completion, owner-labelled account presentation, validated setup submission, inference and guest activation remain unwired; an empty account list does not establish readiness.
