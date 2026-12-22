# Electron 43 desktop runtime

The desktop app uses Electron 43.8.1, electron-builder 26.15.3, and
electron-updater 6.8.9. Electron 43 embeds Node 24 with module ABI 148 and
N-API 10. Native dependencies must be validated inside Electron, not only with
the repository's standalone Node process.

## Breaking changes and mitigations

- electron-builder 26 moved Windows signing fields under
  `win.signtoolOptions`. The GCP signing hook, certificate subject, SHA-1,
  and publisher name use that object.
- `better-sqlite3` 13 and `node-pty` 1.1 use supported N-API prebuilds.
  Do not ask electron-rebuild to traverse every package with those names:
  Gemini carries an optional legacy `node-pty` 1.0 copy that does not compile
  against Electron 43.
- `@github/keytar`, `@hurdlegroup/robotjs`, and `gl` are ABI-bound and
  are rebuilt for Electron on each target platform.
- `gl` 9.0.0-rc.10 uses NAN. V8 15 requires an
  `ExternalPointerTypeTag` when creating or reading `v8::External` values,
  so the repository applies `patches/nan@2.26.2.patch` on V8 15+.
- `sharp` 0.35.3 and `@qwen-code/audio-capture` use platform N-API
  packages. Sharp is tested with a real image transform. Qwen capture is
  tested by starting the native backend and requiring non-empty PCM output.
- Packaged native `.node` files remain unpacked from ASAR. The Windows build
  keeps Windows prebuild directories and runs the same rebuild command on the
  Windows guest.

## Required validation

Run these checks from the repository root:

```bash
pnpm --filter @aglit-ai/desktop-app run rebuild
pnpm --filter @aglit-ai/desktop-app run smoke:electron-native
pnpm --filter @aglit-ai/desktop-app run smoke:electron-native:audio
pnpm --filter @aglit-ai/desktop-app run smoke:prod-deps
pnpm --filter @aglit-ai/desktop-app run type-check
```

`smoke:electron-native` runs inside Electron and performs a SQLite query,
PTY spawn, keytar load, robot pointer read, headless GL draw/readback, sharp
transform, and Qwen native backend load. The audio variant also captures
500 ms and requires non-empty PCM bytes.

The macOS and Windows managed guests must each run the native and audio smoke
after packaging. A package is not release-ready until the packaged app starts,
ports 49117-49119 are healthy, the stable device alias reports the expected
device identity, and the authenticated app route shows a nonblank real stream.

## Canary rollout and soak

```mermaid
sequenceDiagram
  participant CI as Local validation
  participant Host as Managed host
  participant Guest as Agle canary guest
  participant Alias as Stable device alias
  participant UI as Authenticated app
  CI->>CI: Typecheck, native smoke, production dependency smoke
  CI->>Host: deploy:managed:fast:canary
  Host->>Guest: Install candidate generation
  Guest->>Guest: Start app and validate native modules
  Guest->>Alias: Refresh device registration
  Alias->>UI: Serve authenticated app and stream
  UI->>CI: Visual proof plus persisted dispatch evidence
  CI->>Guest: Soak and monitor health
```

The default canary is the demo-tagged managed cohort (`--tags canary`, currently Milly). Do not broaden the
rollout until the canary has:

- completed startup with the expected Electron version and device identity;
- passed the native/audio smoke on its actual operating system;
- maintained healthy app, supervisor, tunnel, and ports 49117-49119;
- completed an authenticated chat dispatch with a nonblank real stream; and
- completed the configured candidate health window without crash loops,
  stale registration, or updater errors.

Record the deployment execution ID, candidate generation/version, stable alias
health response, UI screenshot, persisted chat/stream evidence, soak start/end,
and any anomalous restarts.

## Rollback

Rollback is generation-based:

1. Stop promotion and keep broader rollout disabled.
2. Select the last known healthy managed generation recorded by the deploy.
3. Redeploy that generation to the Agle canary through the managed rollout
   path; do not use the deprecated GitHub release flow.
4. Verify the app runs inside the guest, ports 49117-49119 share the expected
   process/session, and the stable alias returns the expected device identity.
5. Re-run authenticated chat and stream proof, then soak the restored
   generation before resuming rollout work.

Do not point users at a raw quick-tunnel hostname during rollback. If the
stable alias is stale, wait for watchdog recovery and refresh registration
behind the device alias.