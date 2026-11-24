# Chat timeline following
> Readable guide: [Chat](../../.aglit/wiki/product/chat.md). This file remains the working note.


New messages, streaming text and resizing tool cards follow the bottom until the
reader scrolls more than 80 pixels above it. Small upward movements within that
margin keep following enabled, including tool updates followed by a speak card.
Wheel and touch capture handlers must use that same margin before pausing;
an upward input that cannot scroll a short chat must not disable following.
Sending a message or scrolling down into the margin resumes following. Reopening
a near-bottom pane follows the latest end. Exact-end checks retain their 2-pixel
tolerance for history pagination.
Content height changes and programmatic animations preserve that intent.
Queued scrolls recheck it so a reader can pause immediately. Retained reading
positions still restore when reopening a pane, and paginated history preserves
its existing anchor.

A pending activity scroll survives subsequent tool refreshes with the same keys
before the next animation frame. Updates share one queued frame and use the
latest scroll callback. Session changes, history loading and unmounting cancel
the queue; reader intent and pending history restoration are rechecked at execution.

In Staging, exercise a user → thought → speak turn. Verify that the speak card is visible when following the latest turn, and that new speech does not jump the timeline while reading older messages.