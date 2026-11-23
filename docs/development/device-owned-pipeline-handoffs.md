# Device-owned Pipeline handoffs

Each step or workflow consumes work from its predecessor’s device. The device that finishes a step owns the queue of offers for its successors. An eligible worker reads the frozen Pipeline definition before claiming an offer. The API and UI can assemble a run view from the devices’ receipts, but that view does not advance the run.

## Run admission

A Git trigger or an authorized manual trigger pins the source revision, the Pipeline configuration hash, and the runner requirements for each node. The trigger enqueues only root nodes. The device that admits a node checks the package, source, configuration, node identity, and worker eligibility against the approved definition. It resolves the command from the pinned package scripts, never from the incoming message. The same rules apply to agent workflows and command steps.

A pipeline may have several open runs at once. A run that waits only at a gate holds no lane, so newer commits keep running earlier stages and the same stage; each stage keeps a bounded list of commit candidates that a person can deploy or redeploy. See [package Pipelines](../agent-guidance/package-pipelines.md) for the admission and candidate rules.

## Queue ownership and claims

The device that completes a step owns the offers for its direct successors. Eligible devices pull from that queue. An offer does not bind to a particular worker until an authorized worker claims it. Claiming retains the offer and records the worker and attempt durably. A disconnected worker retains its claim until its execution reaches a verified terminal state.

On success, the worker durably records the terminal receipt and its own successor offers before acknowledging completion to the predecessor. The predecessor retires the offer on that acknowledgement and retains the receipt for replay detection. On failure or cancellation, it makes the same offer claimable again under a new attempt ID. A retry can use a different eligible device. A duplicate terminal receipt must never reopen or close a newer claim.

Use the existing authenticated device transport. Bind each claim and result to the queue owner, worker, run, node, source revision, configuration hash, and attempt. For joins, require receipts for all predecessors and one durable claim across their offers before execution. An approval applies to the exact release target and candidate. Resource limits and release publication custody remain local to their respective owners.

## Release evidence

Build receipts carry the artifact hash and original custody. The deploy device verifies the exact bytes or fails closed when they are unavailable. Move candidate and acceptance evidence alongside the corresponding handoff. In particular, do not make a decentralized publish step call back to the old controller’s active run for permission to publish. Existing publisher credentials, signing checks, target gates, and replay protection still apply. Cloudflare transports authorized traffic and stores no Pipeline state.

## Migration and acceptance

Use the existing destination queue in device-pipeline-external.cjs as the receiver. Add a versioned handoff path before changing the orchestration of any live release. Stop legacy admission for the cutover and close or cancel the existing attempts through their native owners. Start fresh runs on the new path. Do not let both schedulers admit the same run.

First validate a two-device Pipeline that uses harmless commands. Stop the original trigger device after the first step is durably queued on another device. Verify success reaches the successor, including when the successor is offline and later returns. Replay delivery after a lost acknowledgement and restart both producer and consumer across their commit boundaries. Verify one execution. Exercise separate branches, a join, an approval, rejection of a mismatched revision, and cancellation before admission. Move build-to-Staging onto the new path after it can verify artifact provenance and run without the trigger device.
