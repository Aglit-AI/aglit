# Blocked step status reader

The public Package CD target may carry a closed `blocker` with a configured stage
and one fixed reason: `command-failed`, `app-store-version-ahead`,
`app-store-unavailable` or `store-rejected`. Raw command errors, paths and provider responses remain
private. App Store reasons require the exact iOS capability and build or production stage;
an existing review is an ordinary wait rather than an error.

The reader shows Blocked for failed build/deploy/workflow steps, including a
reported blocker while the runner is waiting. Actual running, ready and idle
states do not inherit an older command blocker. A fresh rejection blocks only the
exact source-bound current mobile candidate; older or unmatched store builds do
not. Reported rejection requires that candidate and also works in the overview;
completed submission still does not prove store approval. Existing status rows and layout are unchanged. The overall badge continues
updating while a reviewer-message draft is focused.

This is the first, reader-only rollout. It accepts and renders the optional field
but emits none. A later producer change must wait until the Public API release
containing this reader has actually completed production verification, then use
the existing deployed-reader ancestry gate before sending the new field.
