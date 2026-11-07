# Windows Pipeline commands

Desktop's Windows branch uses `scripts/windows/pipeline-command.cjs`. The Mac
controller coordinates the queue; the configured physical Windows builder runs
native package commands in its existing signed-in account. No publisher credential
or application identity is transferred, and no public listener is created.

The owner configures `~/.aglit-ai/pipelines/windows-runner.json` privately with
`version: 1`, `sshTarget`, the verified `hardwareUuid`, standalone `node` path,
`repository` object cache, reusable build `cache`, and the existing `sourceOwner`.
The original Windows repository must already contain the source history. Configure
existing SSH authentication and known-host trust before enabling the branch.

Each command verifies the hardware, transfers committed Git objects over strict
SSH, and uses a normal limited-user one-shot Scheduled Task. Windows prepares the
frozen source and runs the existing dependency/build/publication implementation.
The controller observes the saved native receipt and redacted logs. Repeating an
observation never starts the task again. Native receipts, source provenance and
build outputs remain on the builder. Unknown outcomes retain their original job;
capacity waits return to the normal queue.

Build and canary steps run automatically. Production remains behind the Desktop
pipeline's candidate-specific manual approval. The Windows runner does not grant
Store approval, relax signing policy, or publish a production release on its own.

When the owner enables automatic unsigned canary publication with
`allowUnsignedCanary: true`, the native worker creates the existing private
continuous-publication policy for **canary only**, pinned to its immutable native
inputs. Build and canary reuse those exact input bytes and paths. A changed input
or existing different decision is held for inspection, never overwritten.
Native inspection, the company publisher, client unsigned-code consent and
Windows application security remain required. Stable publication still requires
the candidate-specific production approval and its applicable publication policy.
