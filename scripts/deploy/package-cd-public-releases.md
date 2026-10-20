# Host and Desktop continuous releases

Each native platform has a dedicated checkout in the serial package queue.
`pnpm run build` packages once. `pnpm run deploy` uploads only that build to the
package's public GitHub release repository and waits for the existing independent
publication workflow. Deploy succeeds only after the workflow succeeds and GitHub
reports the exact inspected asset sizes and SHA-256 digests, including the receipt
and updater metadata. Dispatching a workflow alone is not a successful deployment.

```mermaid
sequenceDiagram
    participant Queue
    participant Package
    participant GitHub
    participant App
    Queue->>Package: build at frozen source
    Queue->>Package: deploy same artifact
    Package->>GitHub: inspect, stage private source-repo candidate, dispatch verifier
    GitHub-->>Package: successful public release with exact asset digests
    Package-->>Queue: deployed
    loop Every five minutes
        App->>GitHub: check public release
        GitHub-->>App: receipt and updater assets
    end
```

The pipeline publishes releases; installed applications own fetching and applying
updates through their existing native updater. No pipeline device cohorts or native
acceptance dispatch are required to publish a package.

Continuous builds use `major.minor.(basePatch + ancestorCommitCount)` from their
frozen Git source. Both platforms derive the same version without editing tracked
marketing versions or allocating a clock-based build number. Native builds require full Git history. The publisher verifies the same count
through GitHub’s commit history API without changing the existing workflow; all three version components must fit 0–65535 for Windows. Manual builds
retain the committed package version. Existing releases are immutable: an exact
same-platform publication can be reused, while different bytes at the same version
are refused. A second platform may add its disjoint assets to the same version.

`release:github --mode stage` remains a manual candidate operation. Package deploy
uses `--mode deploy`, which waits up to 75 minutes for its unique candidate's
workflow, including queue time. Failure, missing digest, timeout or mismatched
publication fails the deploy command and preserves the candidate for inspection.

Candidates are verified private prereleases in `Aglit-AI/monorepo`, staged with the native builder's existing source-repository authority. The builder uploads a private draft, verifies its exact inventory/digests, then finalizes it as a private prerelease with `--latest=false`; this makes it readable by the workflow's existing contents-read token without exposing any bytes publicly. The unchanged publication workflow uses its existing `GITHUB_TOKEN` for source-repository reads and private candidate downloads; public release writes use its existing `RELEASE_REPO_TOKEN`. No credentials are copied or new grants required. An explicit private candidate HTTP 404 may select an older manually staged public candidate; permission errors and unknown outcomes fail closed.

The workflow independently inspects the downloaded bytes before any public write. The first platform creates a new public version draft, uploads the exact inspected inventory, verifies all asset sizes/digests including receipt and updater metadata, then publishes it. The second platform appends only its disjoint assets, with its receipt last. Exact already-published bytes can be reused; changed bytes or existing incomplete drafts are held. Private candidates, unfinished private drafts and uncertain public drafts remain for inspection on failure and are never overwritten or deleted automatically.
