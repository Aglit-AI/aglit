# Fast Production path for Dev-verified fixes

Proposal, 2026-12-17. Status: Allen approved **G1, G2 and G5** ("Approve G1,
G2, G5"); G3 and G4 are not approved. G1 (hotfix run), G2 (hotfix steps first on
runners), step 0 timings and Windows Production early readback are implemented;
see [Hotfix runs](../agent-guidance/package-pipelines.md#hotfix-runs). G5 so far
only logs a native-input hash on every Desktop build (`desktop-native-inputs`);
the incremental build itself is not built yet.

Goal: a small fix that is already verified in Dev reaches the Production Demo
Team (Mac and Windows demo computers) in well under an hour after Allen approves
it. Today it takes 1½–3 h because every change goes through the full Desktop and
CLI pipeline, and Production waits for Staging.

Constraints kept: a human approves every Production release (`manualApproval`
stays); no cloud Pipeline state, GitHub Actions or external CI; no new
Cloudflare resources; no automated test runners.

Update, 2026-12-22: option F is done without a light-job slot. The runner treated
every step of this definition as sharing one checkout, although each lane has its
own, so the Windows Publish CLI queued behind Mac steps on Brian. In run fea15e4d
its Staging publish waited 8.9 min for 28 s of work. Lanes no longer wait for each
other; two steps of the same package still take turns.

## 1. Measured timings

Source: Mike's Staging controller run records
(`…/Aglit AI (Staging)/pipelines/runs/<pipeline>/<run>.json`) and step logs
(`commands/<pipeline>/<run>/<attempt>/log.json`), plus the runner receipts on
Brian and Eglit (`…/pipelines/external/commands/<receiptId>/*/receipt.json`),
which show when a step actually launched on the device. "Admitted" is when the
controller handed the step to the runner; "launched" is when the runner started
it. All times UTC, minutes rounded to 0.1.

### 1.1 Run 3ceff9f7 (source 1a722e0675, single-build config 42fd9861)

Created 21:38:39. Production approved for both lanes at 23:48:51 (+130.2).

| Lane | Step | Admitted | Wait before launch | Work | Ends at |
| --- | --- | --- | --- | --- | --- |
| Mac (Brian) | Build (staging + production identity) | +0.1 | 0.3 | 16.7 | +17.1 |
| | Staging (upload, npm acknowledgement only) | +17.2 | **5.7** (Brian busy) | 2.8 | +25.7 |
| | Verify runtime (public readback) | +25.9 | 0.2 | 11.0 | +37.0 |
| | Publish CLI (staging tag) | +37.1 | 0.1 | 3.9 | +41.0 |
| | *waiting for approval* | | **89.2** | | +130.2 |
| | Production (npm runtime, stable) | +130.2 | 0.1 | 21.5 | +151.9 |
| | Publish CLI (latest-darwin-arm64) | +152.0 | 0.1 | 6.3 | +158.4 |
| Windows (Eglit) | *waiting for the lane* (run 5959c89a's Windows Production + Publish CLI) | — | **23.0** | | +22.9 |
| | Build (staging + production identity) | +22.9 | 1.4 | 79.8 | +104.2 |
| | Staging (upload + readback) | +104.5 | 0.6 | 22.0 | +127.1 |
| | Publish CLI (staging, runs on Brian) | +127.4 | 0.2 | 2.2 | +129.8 |
| | *waiting for approval* | | 0.4 | | +130.2 |
| | Production (npm runtime, stable) | +130.2 | 0.6 | 47.3 | +178.2 |
| | Publish CLI (latest-win32-x64, runs on Brian) | +178.4 | **12.3** (Brian running the next commit's Mac Build) | 4.6 | +195.3 |

Commit to Production CLI tag: **Mac 158 min, Windows 195 min.** Mac did 62 min
of work and waited 96; Windows did 156 min of work and waited 39.

### 1.2 Inside the npm steps (3ceff9f7 logs)

Phase lines come from `scripts/deploy/npm-desktop-runtime-release.cjs`.
Custody, publish and pack times overlap (four uploads at once), so sums are not
wall time; readbacks are wall time.

| Step | Parts | Custody check per part | npm publish per part | Public readback (wall) | Other logged work |
| --- | --- | --- | --- | --- | --- |
| Mac Staging | 14 | 1–3 s | up to 57 s | none (Verify does it) | — |
| Mac Verify | 14 | — | — | **10.3 min** (39 polls) | — |
| Mac Production | 14 | 1–5 s | up to 46 s | **10.5 min** parts + **1.5 min** qualification | native zip inspection **5.8 min** (`zip-content` 339 s) |
| Windows Staging | 19 | 17–41 s | up to 61 s | **7.7 min** | pack + scan up to 83 s per part |
| Windows Production | 19 | **42–54 s** | up to 73 s | **7.5 min** parts + **3.1 min** qualification | pack + scan up to 127 s per part |

Windows Production uploads the same number of parts as Windows Staging, but its
step spends about 36 min before the readback starts, against about 14 min for
Staging. Its custody check is twice as slow as Staging's and ten times
Mac's, and early (overlapped) readbacks are switched off for Windows Production
(`publishParts`: "a speculative poll synchronously rechecks the remote
supervisor"). The step logs carry no timestamps before the first part, so the
remaining gap cannot be split further yet (see rollout step 0).

npm propagation, not polling, sets the readback floor: polls are already every
15 s, and the last part of 14 typically appears 7–10 min after its
acknowledgement.

### 1.3 Earlier runs (previous two-build config 7147d155)

| Run | Mac: build / staging / verify / publish / build-prod / prod / publish | Windows: build / staging / publish / build-prod / prod / publish | Commit → both Production tags |
| --- | --- | --- | --- |
| 1fbc7370 (2193e629df) | 7.6 / 6.2 / 9.0 / 2.5 / 7.0 / 27.7 / 5.4 | 37.9 / 39.4 / 5.2 / 36.0 / 61.0 / 12.0 | Mac 77, Windows 201 |
| 5959c89a (75c18f32bd) | 7.7 / 3.9 / 8.8 / 4.4 / 8.1 / 19.2 / 4.5 | 33.2 / 31.6 / 5.3 / 35.8 / 59.0 / 5.3 (+16.9 Brian wait) | Mac 117, Windows 244 (46.5 lane wait first) |

Windows Build per identity is 33–38 min, so the single Build step that now makes
both identities takes ~80 min on Eglit and ~15–17 min on Brian (a9ee09b3's Mac
Build: 14.9 min).

### 1.4 Hidden runner waits

The run record counts a step as running from controller admission, so a busy
runner looks like a slow step:

- 99235e12 Mac Staging: admitted 17:18:05, launched on Brian 18:36:52 — **78.8 min** queued, 4.2 min of work.
- 99235e12 Windows Publish CLI: 18.8 min queued on Brian.
- 5959c89a Windows Publish CLI (Production): 16.9 min queued on Brian behind 3ceff9f7's Mac Build.
- 3ceff9f7 Windows Publish CLI (Production): 12.3 min queued on Brian behind ba2fc86f's Mac Build.
- a9ee09b3 Mac Build: 5.3 min waiting for two manually cancelled Builds (ba2fc86f, d83f65f7; 26 min of Brian work thrown away) to stop.

### 1.5 Public API and Web (Mike)

| Pipeline | Build | Staging | Production | Approval delay in today's runs |
| --- | --- | --- | --- | --- |
| Public API | 3.3 median (2.2–3.1 today) | 1.3 median | 2.2 median | 45 min (74b11c0a), 130 min (85388321) — both approved together with Desktop |
| Web | 4.1 median (2.8–3.5 today) | — | 3.2 median | 3–45 min |

A Public API or Console-only fix already reaches Production in ~7 min of work.
In practice it waits for the Desktop approval.

### 1.6 Reliability

Of 102 Desktop and CLI runs since 2026-12-15, three reached Production on both
lanes (1fbc7370, 5959c89a, 3ceff9f7). 56 failed, 17 were cancelled, 22 were
skipped or superseded. A fast path has to avoid depending on the next commit's
run going green.

## 2. Where the time goes (ranked)

Ranked by minutes on the critical path of 3ceff9f7, the slower (Windows) lane
first, then Mac:

| # | Item | Minutes | Kind |
| --- | --- | --- | --- |
| 1 | Windows Build makes both identities in series | 79.8 (≈40 of it is the production identity) | work |
| 2 | Waiting for Production approval (Mac) | 89.2 | waiting (human) |
| 3 | Windows Production step | 47.3 (≈10.6 readback, ≈36 prepare/custody/upload, against ≈14 for the same parts in Staging) | work, partly unexplained |
| 4 | Staging chain in front of Production | Windows 24.2, Mac 23.4 (incl. 5.7 runner wait) | work that Production does not need |
| 5 | Windows lane held by the previous run's Production | 23.0 | waiting (queue) |
| 6 | Mac Production step | 21.5 (12.0 readback, 5.8 zip inspection) | work |
| 7 | Publish CLI waiting behind a heavy Build on Brian | 12.3 (16.9 and 18.8 in earlier runs) | waiting (runner) |
| 8 | Public readback (Mac Verify) | 10.3 | waiting (npm) |
| 9 | Second readback for the qualification package | 1.5–3.1 per Production step | waiting (npm) |
| 10 | Manual cancels of superseded Builds | 5.3 delay, 26 min of Brian work lost | waiting |

Real work on the Windows path is ~156 min and waiting ~39 min. On Mac, work is
~62 min and waiting ~96. Most of the waiting is approval timing and runner
queues; most of the work is the Windows build and the Windows Production upload.

## 3. Options

Savings are against 3ceff9f7. "Gate change" means it changes when or whether a
release check runs, or the documented queue rules; those need Allen's explicit
approval and are listed again in [section 5](#5-gate-and-policy-changes-needing-allens-approval).

| Option | Saves (critical path) | Risk | Gate change? |
| --- | --- | --- | --- |
| **A. Approve Production when the run starts**, not after Staging. `promoteRun` already accepts an approval on an unstarted pending stage, and the scheduler still waits for every prerequisite (`promotionPrerequisitesComplete`). Usable today with `aglit-staging pipelines promote … --run <run> --source <commit>` while the run is the newest (Console only if it shows Approve on a pending stage). | Mac 89 min on 3ceff9f7; any lane where approval lags | Allen approves before seeing Staging, but Production still runs only after Staging succeeds. Check that a newer merge keeps the approval (the 2026-12-14 note says Windows stages were superseded and lost it). | No |
| **B. Approve each pipeline on its own.** Approve Public API and Web Production as soon as their candidate is ready, never batched with Desktop. | Up to 130 min for API or Console fixes | None | No |
| **C. Production needs Build only, not Staging** (for a hotfix run, see the path below). | Windows 24 min, Mac 23 min | Production bytes ship before the same commit's Staging upload and readback. Production still runs its own npm upload, readback and qualification, and Dev has verified the fix. | **Yes (G1)** |
| **D. Build the production identity first in a hotfix run**, and the staging identity after it (or in the normal run). | Windows ≈40 min, Mac ≈8 min | None for bytes: each identity has its own receipt and output folder. Staging gets the commit later. | No (only useful with C) |
| **E. Hotfix runs go first on each runner**: wait for the step in flight, not for an older run's whole lane; queued normal steps wait. | 0–23 min Windows lane wait, 5–79 min Brian queue | A normal Staging run is delayed by one hotfix. Never pre-empts a running step. | **Yes (G2)**: changes the documented queue rule "one run works at a time" |
| **F. Light publication steps do not queue behind a heavy Build** on Brian (Publish CLI, Verify). | Windows Publish CLI 12–19 min | Two jobs on Brian at once; Publish CLI is packaging and npm, not a native build. Disk admission still applies. | No |
| **G. Windows Production: early readbacks and faster custody.** Make the remote supervisor recheck asynchronous so `startPartReadbacks` can run on Windows Production too, and find why Windows Production custody takes ~48 s per check (Staging 17–41 s, Mac 1–5 s). | ≈7 min readback overlap + custody/prepare share of the 22 min gap to Staging's pace | Low; custody receipts unchanged | No |
| **H. Mac native inspection once, at Build.** Run the `zip-content` inspection when the archive is built, bind the receipt to the archive SHA-256, and let Production verify the receipt instead of re-reading the zip. | 5.8 min | Low if Production rejects a receipt whose SHA differs | No (the check still runs before publication) |
| **I. Upload the Production qualification with the parts** and read everything back once, as Staging already does. | 1.5–3.1 min | The qualification appears on npm a few minutes before every part is readable. The runtime tag still moves only after the full readback. | **Yes (G3)**: changes the order of a Production publication check |
| **J. Pre-stage the Production npm parts before approval.** Upload the inert production parts right after Build. Approval then runs qualification and Publish CLI only (≈8–10 min). | 20–40 min when approval comes late; nothing when approval comes first (A) | Production runtime bytes become public on npm before approval (no tag points at them). Policy says npm publication waits for approval. | **Yes (G4)**. Not recommended: A gives the same benefit. |
| **K. Incremental native build.** When the lockfile and native inputs match the last Production baseline, rebuild only `dist` (UI, API, Electron) and repack `app.asar` into the retained baseline payload (the repo already has `build:asar:delta` and the Mac `application-candidate` path). | Windows ≈40 → ≈10–15 min (estimate; needs step 0 timings) | Production bytes no longer come from a clean build. Needs a strict eligibility check (lockfile, native sources and Electron version hashes) and a full build on the next normal run. | Build provenance decision (G5) |
| **L. Skip lanes whose inputs did not change.** Narrow the Desktop `watch` list (for example `/scripts` → the script folders the Desktop build reads). | 0 for a hotfix (API and Web are separate pipelines already); fewer superseded Desktop runs and less Brian/Eglit load | A missed input ships a stale Desktop; keep the list conservative. | No |
| **M. Let a new master commit join a running Build.** | — | A Build is pinned to one source commit; "joining" means restarting it. The waste today comes from manual cancels (26 min of Brian work on 2026-12-17). With E, nobody needs to cancel to get a fix out. | Not recommended |
| **N. Shorten npm readback waits.** | ≤1 min from polling; the rest is npm propagation | Polls are already every 15 s. Overlap (G, I) is what helps. | — |

## 4. Proposed path: the hotfix run

A **hotfix run** is a new deployment-run origin next to `candidate` and
`bypass`. Allen starts it for one master commit that is verified in Dev:

```
aglit-staging pipelines hotfix <pipeline> --source <40-hex commit> --reason "<what Dev verified>" [--lane mac|windows]
```

(The same action belongs on the Console Pipelines card as **Hotfix to
Production…**.) Starting it **is** the `manualApproval` for that commit's
Production steps. It records the same request binding and receipt as `promote`,
so a human still approves every Production release. The run's graph, per lane:

```
Build (production identity only) ──► Production ──► Publish CLI (latest-<platform>)
```

The commit still reaches Staging through the normal run. That run reuses the
production receipt the hotfix already built for the same source and builds only
the staging identity.

Expected critical path after Allen starts it, both lanes in parallel:

| Step | Mac (Brian) | Windows (Eglit) |
| --- | --- | --- |
| Admission (E: waits for the step in flight only) | 0–17 (typically < 5) | 0–40 (typically < 10) |
| Build, production identity only (D) | 8 | 38 |
| Production: H and G applied | 14 (from 21.5) | 25 (from 47.3; Staging's pace plus readback) |
| Publish CLI (F) | 5 | 5 |
| Launch overheads | 1 | 3 |
| **Total** | **≈ 28 min** | **≈ 71 min** |
| With K (incremental build) | ≈ 22 min | ≈ 45 min |

API and Console fixes: about 7 min after approval with B alone.

The Mac demo computers, the API and the Console come in well under an hour with
A–H. Windows comes in under an hour only with K, or if G brings Windows
Production well below Staging's pace. Without K, the Windows hotfix is about 70
min, against 195 today.

Even without the hotfix run, A + F + G + H would have cut 3ceff9f7 from 158
(Mac) / 195 (Windows) to about 63 / 160 min, with no gate change.

## 5. Gate and policy changes needing Allen's approval

| ID | Change | Why it is a gate change |
| --- | --- | --- |
| **G1** | A hotfix run's Production needs only its own Build, not Staging deploy, Verify and Publish CLI. | Today Production requires the same commit's Staging publication (`needs` chain; `pipeline-cli-origin-acceptance.cjs` checks prerequisites in the same run). |
| **G2** | Hotfix runs are admitted ahead of normal runs on each runner, waiting only for the step in flight. | Changes the documented queue rule in `package-pipelines.md` ("one run works at a time"; a lane waits for the older run to close it). |
| **G3** | Production uploads its qualification package with the parts and reads everything back once. | Changes the order of a Production publication check. Optional, 1.5–3 min. |
| **G4** | Pre-stage Production npm parts before approval. | Publishes Production bytes to npm before approval. **Recommended: do not approve.** A covers it. |
| **G5** | Production may ship an incremental build (asar repack on a retained baseline) when native inputs are unchanged. | Changes how Production bytes are produced; not a release gate, but a provenance decision. |

Unchanged: Production `manualApproval` on every Desktop, Public API and Web
Production step; per-commit approval binding (an approval never carries to
another commit); custody receipts and native inspection; Staging still gets
every commit.

## 6. Rollout and verification

Each step lands on dev-swarm, runs in Dev, then reaches the devices with one
normal Staging Desktop release (the controller and runners are part of the
installed Staging app). Verify each one on Mike's run records and the runner
receipts, as in section 1.

**Step 0 — measure (no behaviour change).**
- `packages/desktop-app/scripts/package-commands.cjs`: print
  `{"phase":"desktop-build-child","identity":…,"startedAtMs":…,"elapsedMs":…}`
  for each identity child, and timed sub-phases for `build:app`, native helpers,
  electron-builder and sealing.
- `scripts/deploy/npm-desktop-runtime-release.cjs`: add `startedAtMs` to every
  phase line, plus a `npm-runtime-step-prepared` line before the first part.
- `packages/pipeline-app/src/device-pipeline-external.cjs`: record the runner's
  launch time and wait reason on the attempt (today only the device receipt
  shows the 79-min Brian queue).
- Verify: on the next run, the phases of each Windows Build and Production step
  add up to the step time within 1 min. Decide K from the build sub-phases.

**Step 1 — no gate change (A, B, F, G, H, L).**
- A, B: operating practice. Approve Desktop Production on the run as soon as it
  starts, and approve API and Web on their own. Record it in
  `docs/agent-guidance/package-pipelines.md`. Verify the approval survives a
  newer merge (`run.promotions` still set, Production launches when Publish CLI
  finishes).
- F: `device-pipeline-external.cjs` host queue gets a light-job slot for
  publication commands (`deploy:mac`, `deploy:windows`, `deploy:staging` Publish
  CLI). Verify: Publish CLI launches < 1 min after admission while a Mac Build
  runs on Brian.
- G: `npm-desktop-runtime-release.cjs` `publishParts` / `startPartReadbacks`
  enable early readbacks on Windows Production with a non-blocking custody
  recheck; investigate `sharedCustody` on Eglit. Verify: Windows Production
  readback finishes < 3 min after the last acknowledgement, and the step is
  ≤ 25 min.
- H: Mac inspection moves into the Build child that produces the archive
  (`package-commands.cjs`); Production checks the inspection receipt against
  the archive SHA-256. Verify: no `zip-content` stage in the Production log,
  or a logged reuse with the matching SHA.
- L: narrow `/scripts` in `packages/cli/.aglit/pipelines.yaml` `watch` to the
  folders the Desktop build reads, after a dependency check of the build
  scripts. Verify: a Public API-only commit starts no Desktop run.

**Step 2 — hotfix run (needs G1, G2).**
- `packages/pipeline-app/src/device-pipeline-service.cjs`: new deployment
  origin `hotfix`, created only by a person (never a Pipeline task), with a
  reason, a full master commit, and the approval receipt at creation. Its graph
  is Build(production identity) → Production → Publish CLI per selected lane.
  Admission priority per runner (G2). Audit in `candidateAudit`.
- `packages/pipeline-app/src/pipeline-open-runs.cjs`: a hotfix holds only its
  lanes' runners, for its own steps.
- `packages/pipeline-app/src/pipeline-cli-origin-acceptance.cjs`: accept a
  hotfix run's Production whose prerequisites are its own Build (the
  prerequisite walk already uses `node.needs`). Confirm the 2026-12-14 failure
  of candidate-only promote runs ("Current original CLI promotion acceptance
  denied") does not apply to the new origin.
- `packages/desktop-app/scripts/package-commands.cjs`: Build takes an identity
  selection from the runner (`AGLIT_DESKTOP_BUILD_IDENTITIES=production`). A
  normal Build skips an identity whose receipt for the same source already
  exists and verifies it.
- `packages/cli/.aglit/pipelines.yaml`: no change to the normal graph. A
  `hotfix:` block names the steps the hotfix graph uses per lane.
- CLI and Console: `pipelines hotfix` command and the Console action.
- Verify end to end on one real Dev-verified fix: run record with origin
  `hotfix`, Production approved at creation, Mac `latest-darwin-arm64` and
  Windows `latest-win32-x64` npm tags at the fix commit, `aglit update --json`
  on one Mac and one Windows demo computer shows the new runtime, and the
  normal run for the same commit later publishes Staging without rebuilding
  the production identity. Time it against section 4.

**Step 3 — optional (G3, G5).**
- G3 in `npm-desktop-runtime-release.cjs` `publishPrepared`: qualification
  joins the parts' readback in Production, as in Staging.
- G5/K: incremental build eligibility and asar repack in
  `package-commands.cjs` (reuse `scripts/update-packaged-asar-from-dist.js`).
  Verify the repacked runtime boots and passes native inspection on a Mac and a
  Windows Staging computer before the first Production use.

## Decisions for Allen

1. **G1** — may a hotfix run send Production ahead of Staging for a Dev-verified commit (you still approve it)?
2. **G2** — may hotfix runs jump the queue on Brian and Eglit (never pre-empting a running step)?
3. **G5 / K** — is an incremental build (asar repack on the last Production baseline) acceptable for Production when native inputs are unchanged? Without it, Windows hotfixes stay around 70 min.
4. **G3** — optional: upload the Production qualification with the parts (saves 1.5–3 min).
5. **G4** — recommended **no**: don't pre-stage Production npm parts before approval.
6. Practice from now on (no gate change): approve Desktop Production when the run starts, and approve Public API and Web Production on their own.
