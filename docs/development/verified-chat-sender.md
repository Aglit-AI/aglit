# Verified chat sender attribution

An enrolled key authenticates a device, not an instruction from its owner. Keep the existing SDK operator credential unchanged. A separate, visible and revocable grant, issued in an authenticated owner session, authorizes the enrolled device key to send messages as the owner within the specified chat scope. It does not require confirmation for each send and must never be accepted at approval, release, or employee-relay endpoints.

Bind the signature to the protocol version, account, team, device, key fingerprint, grant, destination employee and chat, accepted content digest, message ID, and timestamp. Use the enrolled signer without exporting the private key. The receiver verifies the signature, active enrollment, grant, and current ownership before deriving the author. Durably deduplicate acceptance; retries must not run another turn. Do not promote unsigned SDK sends or employee relays. Console, native, and mobile account attribution remains sourced from authenticated ingress. Only verified originating-device proof warrants “From <user> on <device>, verified.”

## Existing components

`pending-chat-message-handler.ts` validates message input and passes middleware identity and client message IDs. `chat-tool.ts` distinguishes employee provenance, local SDK operators, and authenticated accounts. `provider/prompt.cjs` renders the model-facing sender context. `remote-access-public-auth.ts` and the enrollment trust services validate enrollment and resolve trusted keys; they are not permission to act as the chat owner. `client-key-audit.ts` records enrollment, coalesced use, and revocation, not signed messages. `delegated-task-cancel.ts` writes its own cancellation audit. Preserve existing action-specific audit and replay safeguards while integrating the ledger.

## Chat acceptance and replay

The queue's ten-minute in-process cache only coalesces concurrent retries. The pending-message mailbox owns durable acceptance; the timeline is a projection and its recent-entry scan is not an authoritative replay check. Reuse the mailbox receipt for a verified send. Bind its durable message ID to the verified proof and payload, return the original receipt only for an identical retry, and reject conflicting reuse. Do not separately mark a proof consumed before the mailbox has accepted it. Apply the same acceptance rule to finalized sends; a response wait must not create another turn.

## Ledger follow-up

Atomically append canonical signed records with a per-device sequence and previous-record hash. Retain historical keys with their epochs. A hash chain alone cannot show that its tail was not deleted. Independently witness device-signed checkpoints binding device, epoch, sequence, and head hash. Report conflicts and gaps and claim completeness only through a verified checkpoint. `aglit ledger verify` and `aglit ledger show` are read-only: neither executes, approves, nor redelivers an event. Compare payloads with digests only for readers already permitted to see those payloads. Never include secrets or plaintext in shared checkpoints.

## Dev acceptance

Inspect stored author and model input for verified Console and CLI sends, an unsigned SDK send, and an employee relay. Exercise a push instruction and a task hand-off in an isolated fixture. Confirm wrong account, target, content, key, expired or revoked grant, and replay cannot create a new owner-attributed turn. Confirm the grant cannot approve cards or pass a Production gate.
