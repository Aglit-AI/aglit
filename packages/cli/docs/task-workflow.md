# Device-local task workflows

Use Node with node:sqlite support and the enrolled source computer. Keep workflow plans and receipts in a private coordinator-owned directory. Never use worker replies, project files or raw model output as the trusted coordinator document.

Run the following command to advance state and return pending immutable manifests. It persists reservations even without import. No task starts.

    aglit tasks queue --status workflow --name landmarks --file coordinator.json --json

A minimal coordinator document follows. Replace example IDs with enrolled project, group and employee IDs. Each owner must have the intended model available. Use existing capacity groups and preserve holds.

~~~json
{
  "plan":{
    "version":1, "name":"landmarks", "project":"project-id", "teamGroup":"shared-group", "limit":6,
    "sites":[{"id":"site-1","brief":"Prepare a reconstruction from the private reference packet."}],
    "steps":[
      {"id":"draft","after":[],"limit":4,"employeeGroup":"build","owners":["builder"],"model":"gpt-6.2-sol","prompt":"Build a candidate and capture matched views."},
      {"id":"revision","after":["draft"],"limit":2,"employeeGroup":"review","owners":["editor"],"model":"gpt-6.3-astra","prompt":"Inspect the draft renders against the source photographs and correct the candidate."},
      {"id":"walk","after":["revision"],"limit":1,"employeeGroup":"walk","owners":["inspector"],"model":"gpt-6.3-astra","prompt":"Independently inspect the served scene, plans, collisions and route. No edits."}
    ]
  },
  "receipts":[]
}
~~~

Steps must reference earlier steps. A completed step can release multiple successors. A site has one outstanding reservation at a time. Different sites can run concurrently. Later stages have priority. Change limits in place, with zero pausing new reservations. Existing reservations are retained. Use a new name for a changed graph or site set after reconciling earlier work.

To import pending manifests from the registered project source, explicitly request workflow-import with the same arguments. It uses normal queue import and seal. Existing reservations are included, including those created before lowering limits. If an operation is interrupted, reconcile batch status and retry using the same coordinator file. Use standard page and once/start operations for each batch. The workflow command never starts, unpauses or changes the capacity of a queue.

An operator must inspect the actual task, its model, the output revision and artifacts. A terminal task is insufficient. Each verified receipt must supply key, batch, actor, task, model, revision, evidence (a short private reference), inspected true, verdict "accepted" and inputs mapping direct predecessor step IDs to exact revisions. A successor must use a different actor from each direct predecessor. No model switch is performed by the importer. The ledger trusts the operator, validates dependencies and rejects changed receipts or reused task IDs. Blocked work stays reserved pending reconciliation. Acceptance of a stage never grants product approval.

State lives beneath the device profile in task-workflows, scoped to employee, project and workflow. Do not put the database on SMB. Keep the same coordinator on the same device. The standalone src/task-workflow.cjs entry accepts an absolute private state directory, a plan file and an optional receipt array file. It only advances the local outbox and prints JSON.
