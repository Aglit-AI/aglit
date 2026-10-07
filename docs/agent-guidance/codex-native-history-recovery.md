# Native Codex pending-message recovery

On resume, `CodexNativeConversation` first reconciles pending human outbox messages
against paginated native history. A message is acknowledged only when its native
`clientId` and complete text match the durable entry. An absent message may be sent
only after the scan reaches the end of history. Pending entries survive failures.

History reads use 100 items per page and a 30-second timeout per request. The scan
continues while cursors advance; it has no cumulative page or elapsed-time cutoff.
The former 100-page/two-minute cutoff could repeatedly strand input on a healthy
long-lived thread. Each page yields to the event loop to preserve cancellation and
other sessions. Repeated or invalid cursors and malformed or modified user items
still fail closed. Stop cancels pending RPCs and preserves unconfirmed input.

Large histories can still take time to scan. The outbox currently does not durably
distinguish never-submitted messages from messages submitted before a crash, so
skipping the scan or deleting pending entries is not a safe recovery procedure.
Diagnose a stalled read separately from a progressing scan; do not infer delivery
from text previews or compaction, and preserve the original native thread.

Focused regression coverage: `codex-native-resume.unit.test.ts` verifies recovery
beyond 100 pages and two minutes, confirmation without replay, replay after a
complete absent-message scan, malformed history, hung reads, and cancellation.