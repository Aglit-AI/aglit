# Package pipeline Windows handoff and parity

This is an implementation map, not a deployment or adoption receipt. The original Windows employee is Eglit, device `ecc0ab8810cb1ebf`, on physical `allens-windows.<tailnet>.ts.net`. Its API is inside the original Hyper-V guest; native package CD runs on the physical host. The guest must not impersonate the physical build owner.

## Acceptance and retirement

Preserve the existing UI, stage grouping, URLs, logs, exact outcomes, manually selected gates, source queues, caches, release inputs, and admitted work. Repository package configs become the source of pipeline definitions. The legacy implementation can be deleted only after complete state migration and live proof of equivalent progress and visible evidence. A merged commit, imported catalog, admitted request, or successful controller startup is not that proof.

Keep the original physical task and publishers active until their exact owners positively finish and a reviewed handoff obtains custody. Do not stop tasks, replace identities, copy SSH/application keys, reset profiles, invent agent runs, restart uncertain commands, or create a second publisher to bypass custody.

## Existing canonical boundaries

| Concern | Existing source boundary | Required use |
| --- | --- | --- |
| Remote native admission | `native-pipeline-channel-auth.ts`, `native-pipelines-router.ts`, `device-pipeline-external.cjs` | Existing signed/sealed remote channel, canonical owner grants, fresh roster/key/owner checks and durable source-attempt identity remain authoritative. |
| Original managed Windows identity | `customer-windows-managed-hyperv.ts::readCustomerManagedWindowsHyperV` | Read protected administrator enrollment; bind device, original hostname, host binding, SID, VM ID and enrolled guest public-key fingerprint. IDs supplied in an exchange are selectors, never proof. |
| Private host-to-guest connection | `CustomerHostProductConnection`, `customer-host-vm-control.ts::startCustomerHostVmControl` | Reuse the host-initiated loopback HTTP exchange with its existing private guest token and live connection identity. No host listener or new SSH identity is needed. |
| Guest exchange authorization | `requireLocalSdkHttpAuthorization`, `customer-host-vm-control-router.ts` | A pipeline-specific exchange must use consolidated local SDK authorization, loopback peer verification, local-guest runtime guard, strict schema and query rejection. |
| Host native replay ledger | `customer-host-vm-control-journal.ts::createCustomerHostVmControlJournal` | Reuse the original-owner private durable admission pattern. Its VM-control ledger and operation contract are not pipeline authority and must not be widened. |
| Windows listener/task proof | `pipeline-windows-listener-handoff.cjs::{nativeSnapshot,bindProfile,observeOriginalWindowsPair,nativeWindowsDesktopQualification}` and `pipeline-windows-listener-native.ps1` | Prove physical hardware/SID, exact task instance and XML, native Node/script hashes, process birth and original pair state. A registered name or guest process is insufficient. |
| Windows private files/queues | `customer-controller-windows-custody.cjs::{heldPrivateWindowsBytes,heldPrivateWindowsBatch,admitWindowsDirectory,admitCanonicalWindowsQueues}` | Preserve original NTFS ownership/ACL and actual native handles, finite/heavy capacity wrappers and their source-bound lease owners. POSIX mode checks are insufficient. |
| Frozen Windows package inputs | `package-cd-windows-native-input.cjs::{admit,environment,sealBuild,verifyBuild}` | Keep exact source, package, fleet exclusions, baseline/archive pins and signing policy. Public bytes and build inputs confer no publication authority. |
| Actual package receipts | `package-build-receipt.cjs`, `package-cd-windows-native-input.cjs::binding` | Preserve `.deploy-state/<package>-package.json` and `windows-native-inputs-<buildReceiptSha256>.json`; retain source and input digests. |
| Legacy source runner | `pipeline-runner.cjs` | Current source explicitly retires new legacy starts. Retained inspection/reconciliation is not a generic command dispatch API. Do not restart `listen-builds`, `build` or `execute-command` through it. |

The VM-control pull worker is currently active only when `!adopted`, and its contract permits only stop/restart lifecycle intents with factory guest owner identifiers. Eglit needs a separate pipeline worker for its adopted enrollment. Reusing that mechanism does not mean enabling or broadening VM-control actions.

## Minimal pipeline pull protocol

A separate `/customer-guest/pipelines/exchange` local SDK endpoint carries only pipeline exchange actions. The canonical remote endpoint still receives encrypted employee requests; the local exchange never becomes a plaintext Worker bypass.

1. The original host controller reads its current enrollment and holds the existing live `CustomerHostProductConnection`.
2. It polls with an ephemeral process lease and the exact enrolled owner binding. The guest independently compares this with its trusted physical handoff certificate; it never enrolls or grants a host from posted fields.
3. A delivery contains a durable native receipt ID, canonical admission digest, immutable target-owner authorization and exact source/config/node/attempt-bound command admission. It contains no free-form shell text, physical working-directory selector, environment override or caller-supplied task.
4. Before execution, the host independently fetches/prepares frozen source under existing repository/cache policy, recompiles the config, matches the package command and script digest, and checks the current owner grant plus physical custody.
5. Both guest queue and physical replay ledger must durably claim the same receipt/admission/attempt before the native process starts. A lost claim reply cannot create another command.
6. The host advances its durable supervisor, returning actual receipt/log observations. Accepted/running does not mean succeeded; no exit code or completion time is synthesized. Unknown native closure stays uncertain and is not replayed.
7. Every asynchronous boundary rechecks connection, enrollment, grant revision and physical custody. Transport disposal stops exchange requests without signaling the native supervisor.
8. Restart recovery reattaches to exact durable physical receipts; a fresh process lease cannot reclaim uncertain work without the original ledger's custody proof.

The private exchange is marked `x-aglit-native-main-only`. Ordinary renderer proxy requests must not receive SDK-token injection for it. The original Windows relay exposes a main-process-only request closure over the existing GuestChannels and protected SDK token; it creates no new token or listener. A connection lacking this capability is unavailable. The ordinary product renderer cannot authorize physical receipt observations by issuing a fetch to its proxy origin.

The transport implementation is not activation. The guest queue, physical executor, host grant installation, restart recovery and shutdown ownership must be wired and verified before enabling this path.

## Commands and agent workflows

Physical package commands execute on the original Windows host using its actual source worktree, caches, native input pins, finite/heavy capacity queues and supervisor receipts.

Agent workflows run through the canonical enrolled employee task runtime in the original guest, using a real frozen guest source workspace. Preserve actual task/run/session references and closure-safe task outcomes. Do not pass a physical host path as a guest task working directory. If an agent needs physical tools, a separately authorized canonical host-tool binding is required; ordinary guest terminal execution and host diagnostic forwarding do not establish that authority.

A Windows branch can therefore contain physical command nodes and canonical guest agent workflow nodes without pretending both share one filesystem. The compiled node identity, frozen source/config and dependency ordering bind them; only explicitly pinned artifacts/receipts cross the boundary. Any workflow requiring a physical artifact must have an actual accessible artifact reference or an authorized host-tool capability.

## State and gate/history parity

Before retiring original Windows CD, import and certify at least:

- Original physical package CD configuration, source repository/path normalization, package signatures and native input selectors.
- Dispatch owner rows, active/pending/observed source IDs, observation records, retry/not-before times, per-package leases, recovery/build request journals and exact accepted identities.
- Completed/current package states, immutable source/script signatures, build/native-input receipts, retained failures and archive references.
- Existing physical source/cache/build directories and signing/fleet/baseline policy pins; no relocation or replacement caches presented as retained state.
- Native process/task descriptors and original finite/heavy queue owners; an idle guest is not physical idle proof.
- All Windows KV gates under `package-cd:eglit`, the actual original target ID `desktop-app-win` (there was no original Host Windows target), and canonical stages `build`, `canary`, `verify-canary`, `default`, `verify-production`.
- Current selectors `pipeline-current:eglit:<target>`, bounded `pipeline-run-index:eglit:<target>:` pages, `pipeline-run:<runUUID>` packets and `pipeline-log:<runUUID>:<attemptUUID>` packets. Validate source/target/run/attempt bindings and preserve incomplete history cursors or unavailable logs explicitly.
- Frozen historical definitions, branch/stage grouping and task references. Superseded unattempted stages remain unattempted; missing evidence is not an empty successful log.

The evidence reader and adoption planner now explicitly support the original Eglit serial snapshot and its sole Desktop Windows target. This source support is not an installed import or a verified handoff. The companion import, protected certificate transport to Agle, and final sole-authority transition still require completion and live verification; substituting Agle IDs is invalid.

Live proof must cover physical admission and actual closure, independent package progress, gate preservation, source supersession, cache reuse, historical log/task links, and the real New Pipeline/UI path. Keep all old evidence until the user-requested parity is demonstrated.

## Current source checkpoint

Original Windows companion import now requires a protected verifier to bind the exact certificate, native snapshot and raw configuration digests. It applies only the existing Desktop Windows branch gates, preserves Mac gates and Agle source queues, archives serial source observations, and retains imported historical records and logs. Canonical archive paging covers Agle first and then the separately certified Windows companion. Enrichment is restricted to unchanged imported historical execution definitions; conflicting bytes are rejected and truncated logs remain incomplete. These are source capabilities, not installed parity evidence.

The one-time `transfer-windows-pipeline-handoff-to-agle.cjs` operator command requires a reviewed standalone exporter and its SHA. It runs only the existing pinned SSH peer on the original Windows physical host, waits for actual successful export closure, and writes a private fixed Agle receipt. It accepts neither a posted transport-verification flag nor caller-selected host/identity/certificate paths. It has not been invoked. No retirement, native extension installation, source-owner grant or live admission has occurred through this path.

The latest read-only Agle retirement check still refused with `Original package owner remains active or unresolved`. Keep the original launcher, admitted work and all legacy state until guarded custody permits handoff.
