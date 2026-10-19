# Task completion results

The enrolled managed VM's private SDK may read an AIDE experiment through
`p1_task get` or `get_run` only after consolidated authorization verifies the
backend-owned leaf binding and controller journal, exact experiment task/run/chat,
readable original root task, and persisted device/agent/task scope for both chats.
A source tag does not grant access. This evidence exception cannot authorize task
updates, execution, continuation, cancellation, approvals, another run, or another
employee. The same checks run when the native receipt is revalidated. Reviewers
use this normal evidence path rather than bypassing authorization after a 403.

Task details let users add up to ten optional labeled HTTPS result links while completing a task. Each result has a title (1–120 characters), URL (at most 2048 characters), and `link` or `image` kind. The canonical task stores `completionArtifacts`; the strict `p1_task` update input uses `completion_artifacts`. An empty list clears results, and omitted input preserves existing results. Reopening a task preserves its result history.

Results appear as clickable titles in a compact shared web/mobile Results section. Images load only after clicking Show image preview, with anonymous CORS and no referrer. Opening task details does not fetch external links or previews. External sites retain their own access controls; no credentials or content are fetched on the server.

The shared validator rejects unknown artifact properties, unsafe schemes, embedded URL credentials, control characters, invalid kinds and oversized inputs before persistence. Existing task authorization and canonical ticket resolution govern result reads and writes. Artifact links are informational: they do not replace completion proof, employee delivery, or manager acceptance.

Focused coverage exercises validation, completion without links, canonical-ticket updates, fresh service readback, reopen/clear behavior, missing authenticated-store records, requester preservation and manager acceptance semantics. `TaskResults.test.tsx` verifies clickable links and explicit image loading. These source checks do not establish deployed cross-account or desktop/narrow product acceptance.
