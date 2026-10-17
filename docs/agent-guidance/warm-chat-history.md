# Warm chat history presentation

Route and dock entry can paint a previously protected in-memory conversation while a fresh authorization read runs. Persisted snapshots alone never grant this presentation path. A successful protected GET for the exact chat and owner creates the receipt; cold entry still fetches the latest page at offset zero, and normal history merging preserves older pages and optimistic rows.

The independent web transport binds a receipt to its actual account/device/chat connection promise. The selected native/mobile transport binds to the existing security manager scope key, including the verified native session scope. Both also bind renderer generation, exact account, device, owner, conversation workspace and invalidation generation. Credential/account changes, scope-epoch changes and denied or failed reads revoke presentation receipts; late results cannot recreate a revoked generation. Receipts remain memory-only and bounded to 64 entries.

Desktop-local uses a main-owned, opaque profile/renderer scope with synchronous settings-write, VM-selection, navigation and expiration fences. The dock cloud account is a cache grouping key, never the local OS authorization principal.

The enrolled CustomerHost bridge qualifies its opaque scope from the original native OS owner, protected enrollment, original host/VM/device binding and actual native relay lifetime. The Mac controller invalidates before stop/detach/update and on recovering/error status. The Windows relay propagates child/channel closure and lease detach to the same owner. No guest program changes are required. The renderer receives no credential or enrollment identity grant.

```mermaid
sequenceDiagram
  Renderer->>Host SDK: protected generated getChat operation
  Host SDK->>Native owner: qualify original enrollment + live relay
  Host SDK->>Guest SDK: normal authenticated GET (existing authority)
  Guest SDK-->>Host SDK: actual chat response
  Host SDK->>Native owner: recheck same connection + generation + identity
  Host SDK-->>Renderer: exact response + memory-only receipt
  Renderer->>Host SDK: synchronous current scope before warm paint
  Native owner-->>Renderer: invalidate on native lifecycle change
```

A separate synchronous capability signal selects protected request intent; it never grants cache paint. Scope expiration does not disable protected reads: enrolled older-page requests always requalify their own receipt. Native lifecycle subscriptions remain active after presentation expiry, so loss still fences in-flight readers. Protected latest and older-page reads each own their response receipt. Main-frame navigation, renderer account/transport/public-session changes, native relay failure, enrollment changes observed during qualification, bounded scope expiry and failed reads revoke warm presentation. Scope snapshots are valid for at most five seconds since qualification; expiration never reauthorizes an old payload. Legacy desktop VM proxy and unenrolled/fresh-setup CustomerHost connections remain unsupported for warm receipts until equivalent original-enrollment authority exists. Ordinary reads keep their current authentication path.

Live gates remain: warm route and dock paint before network completion; cold latest-page loading; older-page scrolling; account/logout/device/workspace/generation isolation; denial and late-response invalidation; native foreground and recovery behavior. Source syntax qualification does not establish these outcomes.
