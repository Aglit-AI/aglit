# One Metro for physical Android and iPhone

Run `pnpm --filter @aglit-ai/mobile-app run dev:metro-only --port 8081` in the existing dev session. The launcher checks Expo's manifest project root before reusing a running server. An occupied port belonging to another workspace or an unhealthy service fails explicitly; it never kills the listener or silently moves phones to 8082. `ios:device` uses the same launcher and ownership check. Starting desktop dev without mobile enabled leaves independently owned Metro running.

Metro must retain file watching. Do not use `CI=1` to suppress Expo prompts: Expo disables its watcher in CI. The launcher pipes Expo output, which disables interactive port prompts while retaining HMR.

```mermaid
flowchart LR
  Android[Physical Android localhost:8081] -->|ADB USB reverse| Loopback[Physical host localhost:8081]
  iPhone[Physical iPhone USB or network URL] --> Bridge[Existing host development proxy]
  Loopback --> Bridge
  Bridge --> Metro[VM Metro :8081]
  Metro --> Source[mobile-app source and watcher]
```

When ADB runs on the physical host, `adb reverse tcp:8081 tcp:8081` terminates on that host, not inside the VM. The host must forward localhost:8081 to the VM. A network proxy bound only to a phone-facing interface does not satisfy this route. The existing bridge can share one wildcard IPv4 listener between host loopback and the phone-facing network address, preserving the advertised iPhone URL. USB IPv6 listeners remain separate. Use the existing bridge client/start/stop APIs and persisted proxy configuration; do not add ad hoc relay processes. Restore the exact serial's reverse mapping after an ADB/device reconnection if it was lost.

The bridge owns every accepted socket. Closing or retargeting a listener destroys its existing connections; WebSocket peers close together on EOF, error, or close, allowing native HMR clients to reconnect. This also prevents upgraded sockets from hanging listener shutdown. Ordinary HTTP clients abandoning a bundle request cancel that upstream request.

A `/status` response proves availability only. Acceptance requires both physical phones to load the real app, reload, return from background, and recover after a controlled Metro interruption. Record fresh screenshots or video and matching connected-client/bundle logs. Keep authentication failures, WebView/Vite failures, and Appium/WDA control failures distinct from Metro transport failures.

## 2026-09-07 validation

- Focused endpoint/proxy tests passed, including real TCP WebSocket disconnect and server shutdown; 19 existing bridge/iPhone safety tests also passed.
- Running the canonical launcher against live port 8081 reused the existing workspace Metro without creating another bundler.
- Updated the local physical-host development bridge (no packaged-app rollout). Kept the existing iPhone network URL and made host localhost:8081 reachable for Android USB reverse.
- Both actual Hermes clients now appear in the same Metro inspector: iPhone and Pixel XL. Android loaded 2928 modules in 3809 ms after the route repair.
- Controlled restart of the sole owned Metro restored both inspector clients. Native React Native HMR intentionally requires a reload after a Metro restart; inspector recovery alone is not HMR recovery. Native `DevSettings.reload` then loaded iOS in 5121 ms (2950 modules) and Android in 3047 ms (2927 modules).
- Confirmed actual native bundle URLs through `NativeSourceCode`: iPhone uses the maintained USB bridge at `http://[fd81:ab67:d21b::2]:18081/.expo/.virtual-metro-entry.bundle`; Pixel uses `http://127.0.0.1:8081/index.bundle` through ADB reverse. Neither proof is inferred from historical launch intents.
- A temporary dev-only `App.tsx` log marker arrived through HMR on the actual iPhone at 10:38:26.107 UTC and Pixel XL at 10:38:26.208 UTC. The marker was removed and the file restored. No custom automatic reload loop was added.
- Inspected post-HMR iPhone proof shows the real Agle chat and desktop stream: `/session-assets/aglit-agle-agent/09dc662b-8ddb-4a2f-bb94-8f62e34e74f0/iphone/iphone-1788777563325-bzcxy7.png`.
- Inspected post-HMR Android proof shows the real login page and a separate Google sign-in configuration error: `~/Library/Application Support/Aglit AI (Dev)/sessions/09dc662b-8ddb-4a2f-bb94-8f62e34e74f0/android/aglit-agle-agent-android-1788777533511-muihsp.png`.
- Full background/foreground, authenticated Android, and stream-control acceptance remain open under AGLE-1962. Those product gates are not inferred from successful Metro transport/HMR checks.
