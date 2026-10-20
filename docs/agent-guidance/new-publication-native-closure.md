# Native closure before a new Public API publication

A new desired Public API code publication may cross intervening workflows only
when every occurrence is positively closed in the native dispatch journal, has
no exit signal and has ordered creation/closure times. The bounded lookup still
requires the exact older failed target, source and failure time, plus the actual
current package lane and a distinct, not-yet-admitted requested source.

The callback returns intervening rows as `closed_predecessors`, preserving their
sources, status and exit outcomes as closed custody. It makes no metadata-only
claim and changes no old record. The new publisher captures its own four-provider
baseline and publication receipt; no earlier stage is retried or marked passed.
Strict build-retry and stage-plan predecessor checks remain separate.
