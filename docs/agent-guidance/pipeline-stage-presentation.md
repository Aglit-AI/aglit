# Named stages and workflow scripts

The Public API presentation uses a stage with a display name, one command and a list of workflow commands. Each command retains its recorded step identity, script, attempts, exit status and logs. A stage's workflow commands appear together in one Workflows box after that stage; they are not separate top-level deployment stages.

The current ordered command definitions project verification steps into their preceding stage. This presentation adapter preserves command order and does not change the runner, package scripts or persisted execution contract. Recorded custom names are authoritative; raw conventional identifiers display as Build, Production and Production verification. Other pipeline layouts are unchanged.

Status and logs still come from real recorded attempts. A nonzero exit remains Blocked. Missing or truncated evidence never becomes a successful workflow, and stale observations remain Unknown. Logs stay collapsed until requested.
