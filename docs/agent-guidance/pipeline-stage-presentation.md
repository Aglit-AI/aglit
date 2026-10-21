# Named stages and workflow scripts

The Public API presentation uses a stage with a display name, one command and a list of workflow commands. Each command retains its recorded step identity, script, attempts, exit status and logs. A stage's workflow commands appear together in one Workflows box after that stage; they are not separate top-level deployment stages.

The current ordered command definitions project verification steps into their preceding stage. This presentation adapter preserves command order and does not change the runner, package scripts or persisted execution contract. Recorded custom names are authoritative; raw conventional identifiers display as Build, Production and Production verification. Other pipeline layouts are unchanged.

Status and logs still come from real recorded attempts. A nonzero exit remains Blocked. Missing or truncated evidence never becomes a successful workflow, and stale observations remain Unknown. Logs stay collapsed until requested.

Source and Build are separate stage rows connected by the existing circled progression control, without an enclosing Source/Build card. Only workflow groups need a surrounding Workflows box.

Completed recovery controls are not current pipeline stages and do not remain on the main view. Current blocked, pending and uncertain controls remain visible. Run logs and archived records remain available inside one collapsed History section; hiding completed controls does not delete their durable records.

Shared runner source updates wait for the existing finite dispatcher to settle naturally. They do not stop admissions while an unrelated package builds: the unchanged per-package journal still excludes overlapping builds for the same package and coalesces pending sources. The launcher replaces its immutable controller generation only after positive dispatcher closure, the singleton lease and every native package ownership check pass. Explicit operator stop signals still drain admissions and preserve active work. Continuous work can defer a controller upgrade; it does not defer independent package deployments.

`PipelineDefinition.targetMetadata` supplies bounded display entries with `stageId`, `label`, `text` and an optional HTTPS `url`. The authenticated backend catalog owns these entries; the browser uses one renderer for every package. Source links bind to the reported commit, hosted production stages show their deployment addresses, desktop/host stages show their canary or stable release repositories, and mobile stages show their store or console links. Plain text uses the same contract. These are configured destinations, never evidence that deployment or store approval succeeded. Command attempts, exit codes and logs remain authoritative. Unknown or unsafe link schemes render as text, and links open separately without sharing the opener.
