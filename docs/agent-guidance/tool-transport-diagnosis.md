# Local tool transport diagnosis

MCP stdio reports only an error's message to the provider and its stdio log. The transport wrapper must include a recognized nested transport code (for example, `UND_ERR_SOCKET` or `ECONNRESET`) in that message so the persisted failure distinguishes a dropped connection from the ordinary response watchdog. Nested error messages, URLs and arbitrary error properties are not copied into the diagnostic.

A lost response remains an unknown execution outcome. Keep the original execution ID and inspect its persisted result before retrying a mutation. The diagnostic change does not authorize replay, alter the 60-second ordinary-call watchdog, or shorten approval waits. A missing execution record requires admission/routing investigation; it does not prove that a mutation never ran.

Focused validation should confirm that recognized transport codes survive the stdio boundary while nested messages stay private, recovery preserves the original execution identity, and definitive rejections and approval waits retain their existing handling. Follow the repository's current validation policy.

This instrumentation does not establish the cause of any particular production timeout. Original endpoint/generation logs and a successful representative call on the affected authenticated runtime remain required before declaring that incident repaired.
