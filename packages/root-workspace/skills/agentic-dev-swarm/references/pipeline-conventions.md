# Aglit pipeline setup

Add one `.aglit/pipelines.yaml` in each independently deployed project directory. Commit the file on the branch the pipeline will follow. Pipeline definitions use version 1. Check the orchestrator and runners have a runtime that supports that version.

## Define the stages

Use a literal `command` or a `task` for each step. Commands use the step’s `employeeId`. Tasks specify `employeeId` and `message` inside `task`. An attached command workflow can inherit the stage employee. Each step may set `workingDirectory` to a path relative to the repository root. It defaults to the directory owning the YAML file.

```yaml
version: 1
name: API
stages:
  - id: build
    name: Build
    command: make build
    employeeId: 00000000-0000-4000-8000-000000000001
  - id: staging
    name: Staging
    command: ./deploy staging
    employeeId: 00000000-0000-4000-8000-000000000001
    workflows:
      - id: verify
        name: Verify staging
        task:
          employeeId: 00000000-0000-4000-8000-000000000001
          message: Verify sign-in in the staging app and record the result.
  - id: production
    name: Production
    command: ./deploy production
    employeeId: 00000000-0000-4000-8000-000000000001
    manualApproval: true
```

Replace the example employee IDs and commands with the enrolled employees and real commands for the project. One build prepares the release artifacts for both environments. Staging and Production consume the matching source-bound artifacts. Keep caches in the project’s build tooling. A runner keeps its own checkout and build cache. Use an existing artifact handoff when a different employee deploys the output.

Use **Build**, **Staging**, and **Production** as stage labels. Add platform qualifiers in a combined pipeline, such as **Build (Mac)** and **Staging (Windows)**. Preserve stage IDs on renames. Stages in each `parallel` lane advance in order. A stage after the group waits for all lanes. Put candidate checks under the stage that produces the candidate. Sibling workflows run together. Keep production under `manualApproval: true` and approve the reviewed candidate when requested.

## Register the repository

1. Sign in to the owning Aglit account and open Account → Pipelines. [Open Pipelines in Console](https://console.aglit.ai/?settings=pipelines)
2. Choose **New Pipeline**. In **Orchestrator device**, select an enrolled computer the account can manage. It reads Git, owns the queue and run history, and dispatches steps to their assigned employees. Confirm it can read the repository with its existing Git access. Ensure the assigned employees are reachable through Anywhere Access.
3. Enter the Git repository URL. Enter the integrated branch, usually `master` or `main`, or leave the field empty to use the repository default. Keep shared work on `dev-swarm` when the team uses that branch.
4. Select **Initialize repository pipelines**. The dialog discovers the selected branch’s `.aglit/pipelines.yaml` files and registers them together on the selected device.
5. Open the resulting pipeline. Check **Orchestrated by**, the branch and source revision, and the employee on each step. Verify staging against the deployed revision or destination receipt.

The controller queues changes from the registered branch. An admitted run keeps the same source and configuration through completion. When a merge appears missing, check the commit queued by the controller, the build result, the staging deploy result, and the revision serving staging. If controller startup or handoff is interrupted, inspect the original device’s saved state and existing run before retrying registration.
