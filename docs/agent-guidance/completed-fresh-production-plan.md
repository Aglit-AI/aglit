# Extend a completed hosted production plan

`adoptCompletedStagePlan` handles only the explicit Public API or Web change
from `[default]` to `[default, verify-production]` on the original Mac queue.
All other signature inputs must match. A fresh build journal must already be
completed, its exact protected runtime state must be idle with the default stage
completed, and its source must be clean and match the saved deployment SHA.
Pending, failed, ambiguous or unresolved recovery work remains held.

The caller holds the actual package lane and supplies a bound
`assertClosedTargetSource(source, targetId, completedAt)` callback. It must prove
the exact naturally closed target/source/completion occurrence through the
canonical dispatcher, including its original PID and birth identity. Configuration
or a saved success state alone provides no native authority.

The helper preserves the exact old state bytes in a private exclusive archive
and appends one `completed-stage-plan-adopted` event. That event binds the original
journal record digest, request, old and new signatures, state/archive digest,
source, completion time and closed native proof. It never rewrites the original
intent, retained failure, journal row, selected source or completion state.
`assertActive` accepts the new signature only after validating this exact event
and its immutable archive; all original retained-state and checkout checks remain.

The ordinary release path then starts a complete cycle on the newest admitted
source under the new plan, using its normal build, gates and deployment guards.
The old default completion never counts as production verification. The helper
does not build, publish, verify production, fetch, change configuration or admit
an unresolved old occurrence.
