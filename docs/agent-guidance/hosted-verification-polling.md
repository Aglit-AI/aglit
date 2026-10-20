# Hosted production verification polling

Public API, Web and Model Proxy production verification failures wait at the
same `verify-production` stage when the actual package command has positively
closed and native closure is confirmed. Only the fixed package-owned verification
commands qualify, without pre/post lifecycle hooks. These commands inspect the
saved release and production through read-only requests; they do not publish,
promote, rebuild or change credentials.

The next normal configured interval (15–3600 seconds) rereads the stage gate and
resumes the frozen source and artifacts. It skips completed stages and source
fetch/build work. Later merges remain coalesced while this workflow waits. The
last real `error`, `failedAt` and command-closure evidence remain saved; only a
successful complete workflow clears the error. There is no tight retry loop or
new timer.

Unknown command closure remains attention. Build, publication, mobile submission
and native Host/Desktop QA outcomes retain their existing behavior. Native QA
can own an independent real device session after its local verification client
exits; its durable no-replay intent is not a remote-closure proof.
