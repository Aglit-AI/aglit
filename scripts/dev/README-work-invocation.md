# Windows work invocation ancestry

The heavy-build and finite-work wrappers retain their current independent
invocation records, live-owner checks and ancestor custody. On Windows they
query only native PID/parent-PID fields once, then walk that snapshot locally
from the exact current parent PID. The 64-hop limit, 10-second native deadline,
fixed success sentinel and deny-on-unavailable behavior remain in place.
Invalid or duplicate rows and unavailable, missing or cyclic traversed ancestry
reject. The existing live-owner check remains separate; a snapshot does not
make process lifetime observation atomic. System rows with PID/parent PID zero
are valid data, not ancestry proof.

A genuine nine-wrapper diagnostic reproduced the previous rejection with its
original owner still alive and an intact 17-edge parent chain. One native
snapshot resolved that chain in 1,146 ms; replaying the original per-parent CIM
fragment reached its 10,021 ms timeout. The change removes repeated native
queries without creating a new owner, trusting flags, widening a deadline or
changing non-Windows behavior. Build and release acceptance remain separate.
