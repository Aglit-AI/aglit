# Terminal provider policy rejections

Aglit treats explicit provider safety/content-policy rejections as terminal failures.
The allowlist in `provider-policy-rejection.ts` recognizes the verified Codex
cybersecurity rejection, explicit refusal phrases, and explicit policy error codes.
HTTP 401/403/422/429/5xx, quota/capacity messages, transport failures, and model
support errors alone do not establish a policy rejection.

```mermaid
flowchart LR
  A[Native failure] --> B{Explicit policy rejection?}
  B -->|Yes| C[Sanitize category and optional UUID correlation IDs]
  C --> D[Stop retry, status rotation, native recovery and provider fallback]
  D --> E[Persist and display fixed category explanation]
  B -->|No| F[Existing quota and transport recovery]
```

Recognized failures retain `provider_error` for existing consumers and carry only
`policyCategory`, `nonRetryable: true`, and optional UUID IDs from allowlisted
correlation fields. Raw failure messages, reflected prompts, tokens, status codes,
and arbitrary metadata are discarded. A later transport error cannot replace the
terminal rejection. The final routed-provider exhaustion banner never replaces it.

Codex native JSON is framed before raw-output delivery; recognized rejection events
are normalized, and other native error events are left to adapter error delivery.
Provider diagnostics frame stdout/stderr lines before sanitizing recognized refusals.
This does not reinterpret ordinary assistant text as a safety refusal. Unknown error
phrases/codes remain on existing handling paths; expand the allowlist only with an
explicit provider rejection contract. Non-UUID correlation strings are intentionally
omitted. No rejection payload is replayed for validation.

The Codex output path uses the shared native JSON decoder, preserving event order
and emitting each complete assistant/tool/approval event once across arbitrary
chunk boundaries, including concatenated values and a final value without newline.
Stderr diagnostics buffer at most 65,536 characters per line. Oversized lines are omitted
wholly; the next newline resumes normal diagnostic framing. A newline-only chunk
is a record boundary, and process exit flushes an unterminated ordinary line once.
