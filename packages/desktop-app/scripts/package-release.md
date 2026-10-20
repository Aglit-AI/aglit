# Desktop public package releases

Use the Desktop build and publication controls in Pipeline. Its native producer runs `pnpm run build`, then `pnpm run deploy` in `packages/desktop-app` on the original Mac ARM64 or Windows x64 builder, using the same persistent checkout. Build creates installers once and records the exact source, native platform, resolved version, signing policy, artifact directory and exact asset names/sizes/SHA256 privately in `.deploy-state/desktop-app-package.json`. Deploy first rechecks those saved digests, consumes that directory, waits for the independent GitHub inspection workflow, and succeeds only after exact final public assets are verified in `Aglit-AI/desktop-app-release`. It performs no device rollout or second compilation. A failed publication retains the build for inspection/retry.

The shared build helper supplies `AGLIT_PACKAGE_RELEASE_VERSION`. Ordinary builds retain the committed package version. Package CD uses its exact source binding and the shared monotonically increasing numeric version derived from committed base version plus Git ancestor count, without editing tracked manifests. Electron metadata, installer naming and build-info use the same version. Full Git history is required on the native builder. Source changes invalidate the saved build.

Signing is required by default. Approved Windows releases may explicitly set `AGLIT_GITHUB_WINDOWS_SIGNING_POLICY=unsigned-user-accepted` for the build. The saved policy is carried into inspection/publication; Mac artifacts remain signed. Existing native signing, private build workspace, package privacy and independent artifact inspection requirements remain authoritative. Credentials stay on the original builder and are never included in the public feed.

Packaged Desktop defaults to public GitHub updates without signing in. Every five minutes it reads its platform receipt through GitHub’s public latest-download/CDN URL, pins assets to that exact version, and validates the final inspection receipt and matching updater manifest, and downloads available updates through the existing size/checksum/install path. Mac and Windows can publish independently; when the latest release lacks this platform’s receipt (HTTP 404), a bounded 20-release REST lookup selects the previous complete platform release. Malformed or mismatched metadata fails closed. Normal polls do not consume unauthenticated GitHub REST quota. Public requests receive no OAuth headers, cookies or device signatures. The authenticated API/R2 updater feed and local spoof-feed tooling have been removed; there is no custom update feed fallback. Explicit development/local-build/disable settings remain authoritative.

Public releases automatically download and apply every five minutes by default. Packaged ordinary Desktop installs start the same native supervisor as managed guests. The updater starts independently of window creation, including headless/MCP-only sessions; only the qualified serving generation polls automatically. A pending first-open setup, prewarming candidate or retained old process cannot initiate a new replacement. Both platforms apply the inspected ZIP through warm native generation promotion. No automatic update invokes quit-and-install, NSIS replacement or a stop-first fallback.

Supervised Mac and Windows generations use their existing original native supervisor. They never run Desktop NSIS against a copied/immutable guest application. The supervisor re-reads the exact pinned receipt from the same process-selected public channel, hashes its ZIP, and extracts it inside the original profile. Mac admission verifies Developer ID/team/bundle identity, Gatekeeper and notarization. Windows admission reuses the existing full x64 PE and compiled-file/fingerprint verifier and native Authenticode policy. An approved unsigned Windows receipt permits Valid vendor Electron or NotSigned; invalid signatures are rejected. Source, resolved version and compiled build identity must match. No signing identity or access grant is created.

Automatic native promotion uses the existing expected-active-generation guard and a closed `publicUpdate` request. A replacement may warm while conversations run. The native owner verifies its actual tools, native control, capture and routed serving identity before switching new work; old tasks, provider processes and native-I/O owners remain on their original generation until drain. Capacity or unreadable ownership defers application while the old runtime continues serving. The native-produced ZIP SHA256, source, version and fingerprint bind the spawned generation. Its actual main health must prove that identity before success. The old generation clears its pending state and stops its own polling timer only after observing that new active PID/generation/source/version/fingerprint. The new generation continues polling normally.

An occurrence ID is derived from the exact public receipt and saved in the original private SQLite deploy storage before a native apply request. If the response is uncertain, later ticks and process restarts inspect that same native occurrence; they do not submit a new mutation or replacement ID. A known busy rejection leaves the bytes pending and permits another guarded attempt. Explicit `AGLIT_AUTO_INSTALL_UPDATES=0` opts out. Initial migration of an older launcher must set `AGLIT_DISABLE_AUTO_UPDATER=0` and, for an older client that defaults to download-only, `AGLIT_AUTO_INSTALL_UPDATES=1`; this source change does not edit installed launch environments.

```mermaid
sequenceDiagram
  participant App as Desktop updater
  participant GitHub as Selected public channel
  participant Native as Original native supervisor
  App->>GitHub: Poll every five minutes and verify receipt/ZIP
  App->>Native: Warm exact pending public ZIP without stopping old work
  Native->>GitHub: Re-read same pinned public receipt
  Native->>Native: Verify ZIP/native signature/build and preserve old owners
  Native->>Native: Verify candidate tools/native readiness, then switch routing
  App->>Native: Observe exact new active source/version/fingerprint
  App->>App: Clear pending and stop only old-generation polling
  Native->>Native: Retire old process only after its tasks and native I/O drain
```


Source checks are separate from operational proof. A successful source review does not demonstrate a native build, public publication, update download or generation promotion; those require an actual inspected artifact and the normal native/public release owners.

The default public channel is `https://github.com/Aglit-AI/desktop-app-release`. The process may select `https://github.com/Aglit-AI/desktop-app-release-canary` with `AGLIT_PUBLIC_RELEASE_URL` at launch. These are the only accepted values; the setting is captured for the process lifetime, and an invalid value fails the update check without crashing startup or falling back to stable. All receipt, updater YAML, per-platform REST fallback, canonical asset URLs and release-page links stay in that selected repository. Five-minute polling and inspected metadata/byte checks use this same selection for both download and native activation. Cohort configuration and canary-to-stable publication are separate operator/package responsibilities; changing this setting does not install or restart any device.
