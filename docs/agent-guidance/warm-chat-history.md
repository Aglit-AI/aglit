# Warm chat history presentation

Route and dock entry can paint a previously protected in-memory conversation while a fresh authorization read runs. Persisted snapshots alone never grant this presentation path. A successful protected GET for the exact chat and owner creates the receipt; cold entry still fetches the latest page at offset zero, and normal history merging preserves older pages and optimistic rows.

The independent web transport binds a receipt to its actual account/device/chat connection promise. The selected native/mobile transport binds to the existing security manager scope key, including the verified native session scope. Both also bind renderer generation, exact account, device, owner, conversation workspace and invalidation generation. Credential/account changes, scope-epoch changes and denied or failed reads revoke presentation receipts; late results cannot recreate a revoked generation. Receipts remain memory-only and bounded to 64 entries.

Desktop-local and customer-host bridge requests retain fresh protected reads. Their current interface does not expose an independently qualified synchronous transport-continuity signal, so they do not receive a fabricated warm receipt. This is an explicit coverage gap, not complete cross-surface acceptance.

Live gates remain: warm route and dock paint before network completion; cold latest-page loading; older-page scrolling; account/logout/device/workspace/generation isolation; denial and late-response invalidation; native foreground and recovery behavior. Source syntax qualification does not establish these outcomes.
