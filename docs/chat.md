# Chat timeline and presentation

Persisted session events own the timeline. Order tools by persisted start time when available, and merge tool lifecycle records under the same execution identity. Finalization updates lifecycle and suggestions; it does not create a second reply. Distinct persisted messages can contain identical text.

One uninterrupted assistant segment has one thought card. User, other-agent, and system input break the segment. Speech, clarifications, replies, and todo proof keep their own cards. Open reasoning from the thought card without intercepting links, tool controls, or text selection.

Use backend participant metadata for names, initials, and sender treatment; never infer the requester from the device account. Incoming participants share a card style, distinct from the primary agent's plain surface.

The saved open-chat list controls floating chat visibility. The minimized header shows unread and active state; restoring it acknowledges the update without changing whether the chat is open.

## Sending and resuming

An open chat owns its agent, session, and device. Page-level employee selection cannot retarget direct or queued sends. Existing-chat tools require an exact canonical agent/session match; they neither create a chat nor fall back to another agent's or a legacy directory. Routing metadata does not grant access.

An explicit follow-up can resume a task chat through its scheduler lease. The composer follows live session state, not historical summaries. Finalization ends the turn; tool completion alone does not. A pending send can start the next turn optimistically, but a newer stop or finalization wins and a failed delivery restores the previous state.

## Viewed state and motion

Viewed receipts are scoped to the authenticated participant and session. Prefetch, restore, and credential refresh are not intentional views. Acknowledging an update does not close a chat.

Search results do not depend on the paginated recent-chat list. For a loaded conversation, show the latest visible message and activity; use the search response as a fallback when the conversation is not loaded.

Animate newly appended messages and transitions between tool previews, not initial or backfilled history. Respect reduced motion.

See [Chat in the project wiki](../.aglit/wiki/product/chat.md) and [current runtime tools](agent-guidance/current-runtime-tools.md).
