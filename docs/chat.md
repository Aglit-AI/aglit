# Chat timeline and presentation

Persisted session events own the timeline. Order tools by persisted start time when available, and merge tool lifecycle records under the same execution identity. Finalization updates lifecycle and suggestions; it does not create a second reply. Distinct persisted messages can contain identical text.

One uninterrupted assistant segment has one thought card. User, other-agent, and system input break the segment. Speech, clarifications, replies, and todo proof keep their own cards. Open reasoning from the thought card without intercepting links, tool controls, or text selection.

Use backend participant metadata for names, initials, and sender treatment; never infer the requester from the device account. Incoming participants share a card style, distinct from the primary agent's plain surface.

The saved open-chat list controls floating chat visibility. The minimized header shows unread and active state; restoring it acknowledges the update without changing whether the chat is open.

See [Chat in the project wiki](../.aglit/wiki/product/chat.md) and [current runtime tools](agent-guidance/current-runtime-tools.md).
