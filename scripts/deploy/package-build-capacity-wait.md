# Package build disk admission waits

A nested disk gate can close a package wrapper with exit 75 before admitting its
heavy work. Previously the controller displayed `waiting`, but its next pass
required the package's failure-retry opt-in. Desktop and Host opt in only their
verification scripts, so a temporary disk shortage could hold the build forever.

The private `capacityWait` record binds the validated native capacity reason to
the exact source, configuration signature and failure time. It is written only
for a build wrapper with a validated low-space frame, exit 75, no
signal and confirmed native closure. A later controller pass also requires the
matching terminal execution attempt, original source/signature, package lane,
normal retry admission and fresh Build and disk gates. It checks once per normal
interval without increasing the failure backoff.

Actual build failures retain the manifest's retry policy. Deployment/upload
stages, unknown outcomes, bare exit 75, malformed or missing records, changed
source/configuration, and held gates gain no new retry permission. The record is
removed when a new command starts or a different failure is recorded. Historical
waits are not backfilled; their original state and native receipts remain intact.

Qualification requires a real native capacity deferral and a later admitted build
after space recovers, including controller restart while waiting. Syntax or a
recorded reason alone does not prove runtime or release completion.
