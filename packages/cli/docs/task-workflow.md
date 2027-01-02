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

## Project task templates

Commit a versioned `.aglit/tasks.yaml` in each trusted repository. Run the CLI from that repository root. Each template selects a Markdown prompt relative to `.aglit/`. The checkout supplies the instructions, so review the file and preview the rendered task before submitting. The command does not mount the project on a remote worker.

```yaml
version: 1
concurrency:
  expansion:
    team: {id: city-expansion, limit: 40}
    employee: {id: buildings, limit: 5}
templates:
  tier-1:
    name: "Reconstruct {{region}}"
    promptFile: prompts/tier-1.md
    concurrency: expansion
    employee: any
    provider: codex
    model: gpt-6.3-astra
    reasoningEffort: low
    notifications: true
    requireReview: false
```

Write the actual instructions in `.aglit/prompts/tier-1.md`.

```markdown
Reconstruct adjacent buildings {{buildingIds}} in {{region}}.
Compare the result with street photos. Attach before and after images.
After integration, check pending work before proposing nearby sites.
```

```sh
aglit tasks create --template tier-1 --input 'region=Shibuya Crossing' --input buildingIds=123,456,789 --dry-run
```

Replace `--dry-run` with `--status active` to submit one active task. Omitting both creates a draft. Template previews run offline and show the requested settings. They do not check provider access or select a device. Omit employee for automatic assignment or use an employee ID. Omit provider and model for runtime defaults. Reasoning accepts low, medium or high. Review and notification flags leave approval and input requests intact.

Inputs substitute once in the name and prompt. Use single-line values. Missing, duplicate and unused inputs fail. Follow-up instructions belong in the prompt. There is no automatic fan-out. Each new template invocation reads the current files. Editing files leaves existing tickets unchanged.

Creation supplies initial group limits. A conflicting live limit can prevent placement. To deliberately resize an existing group as a team administrator, change the YAML and apply the team setting once and the employee setting separately for each intended owner. Zero pauses a group. IDs refer to shared scheduler groups across repositories.

```sh
aglit tasks groups --apply-group expansion
aglit tasks groups --apply-group expansion --employee EMPLOYEE_ID
```
