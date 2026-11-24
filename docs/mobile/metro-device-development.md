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

After restarting Metro, reload each app before checking HMR. Seeing both clients reconnect in the inspector confirms transport recovery, not that either client loaded an updated bundle.
