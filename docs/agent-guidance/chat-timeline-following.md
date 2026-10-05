# Chat timeline following

New messages, streaming text and resizing tool cards follow the bottom until the
reader scrolls upward. Sending a message or scrolling back to the bottom resumes
following. Content height changes and programmatic animations preserve that intent.
Queued scrolls recheck it so a reader can pause immediately. Retained reading
positions still restore when reopening a pane, and paginated history preserves
its existing anchor.