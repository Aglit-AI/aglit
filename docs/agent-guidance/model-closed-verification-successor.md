# New Model source after closed verification failure

A Model Proxy workflow waiting after its fixed read-only production verification
can admit a newer relevant integrated source. The old command must have positively
closed; the original package lane must also prove exact source/target/failure-time
native closure. Only the unchanged `default, verify-production` plan with exactly
`default` completed qualifies, without verification lifecycle hooks. Matching
Retry requests, unresolved recovery, changed source/configuration and unknown
native custody retain the old workflow.

The existing closed-failure machinery archives exact private failed-state bytes
and a source/configuration/native-closure admission under `recovery/closed-verifications`.
It does not mark the failed verification successful. The target's old state is
preserved until normal watched fetch/fast-forward succeeds. The newer source then
runs a complete normal build, production deployment and verification through the
existing gates and capacity guards. Later source changes remain coalesced.
An explicit stop or capacity deferral before source preparation records positive
no-work custody; an attempted fetch or fast-forward never receives that proof.

Same-source readiness checks still retry the frozen verifier on normal polls.
Native/mobile verification and Public API/Web fresh recovery contexts are outside
this narrow successor path. No provider operation or manual state repair is
performed by the archive helper.
