# Native Codex pending-message recovery

The durable outbox distinguishes never-submitted human input from uncertain native
submissions. Fresh input needs no historical scan. Before sending, the native
conversation persists the thread ID, exact native rollout path, file identity and
last complete byte position. Recovery reads only records after that position and
acknowledges only a completed native UserMessage with the exact client ID and full
text. A transport failure retains the receipt; it cannot cause a blind retry.

Read only the rollout path returned by thread/start or thread/resume; never search
other sessions. Codex 0.159.2 advertises thread/items/list and thread/turns/list in
its generated schema but returns unsupported-operation errors. The implementation
therefore streams its actual persisted item_completed events in 64 KiB chunks,
returning at most 100 user items per read. It skips parsing unrelated tool output.
Each read has a 30-second deadline and checks cancellation between chunks. File
replacement, truncation, partial final records, malformed identity, changed text,
and invalid/repeated positions fail closed. Native startup may return before the
rollout identity record is flushed; capture waits within its own bounded deadline.

Protocol-v2 human entries live in native-queue-v2, inaccessible to old provider
generations that cannot persist submission receipts. Legacy queue entries without
receipts stay uncertain and require one conservative streaming migration scan.
Fresh entries cannot extend that scan: recovery uses a fixed snapshot of uncertain
messages. Preserve the original thread and all unconfirmed bytes. Compaction and
text previews are not evidence of delivery.

Focused tests cover durable crash windows, old-generation isolation, exact content,
legacy scans beyond the former cutoff, bounded hangs and cancellation. The bundled
native protocol fixture uses a synthetic response endpoint (no model inference),
restarts the real Codex process and proves recovery after the saved byte position.
Live deployed chat recovery is a separate release acceptance check.
