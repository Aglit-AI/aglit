# Current-source build observations

The Package CD runner keeps the last complete current-source observation while
its next intent/source lookup is pending. Reports can run concurrently with
those reads; an in-progress refresh must not temporarily withdraw the build
candidate. Completion atomically replaces the observation or revokes it when
source eligibility or the lookup is unavailable. Unsupported targets revoke it
immediately. The existing checked-at freshness and exact failed-occurrence
admission remain required; this observation never starts a package command.
