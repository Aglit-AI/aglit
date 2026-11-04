# Dummy Pipeline Test

A manually triggered pipeline demo using the normal package pipeline contract.

Prepare → Check arithmetic + Check JSON → Complete

All four commands execute locally, print progress and exit. They do not access
credentials, write files, contact services, sign artifacts or deploy anything.
Automatic source-change runs and automatic repairs are disabled.

The package can be discovered after its source is available on a registered
repository branch. Start a run through that package's **New build** control in
user settings → Pipelines. Do not register the whole development repository just
for this demo: it contains unrelated release pipeline definitions.
