# Native mobile voice transport ownership

The shared voice store hands capture, playback and WebSocket reconnects to the
native mobile bridge. Native audio can remain active while the WebView is
suspended. Browser voice must not compete for the same backend session.

At native startup, `voiceServiceStore.ts` clears the browser reconnect timer,
retires its socket before closing it, and advances the transport generation.
Pending browser authentication/open callbacks cannot publish state after that
handoff. Browser `connect()` calls do nothing while native startup or capture
owns the transport; native implementations manage their reconnects.

Explicit stop or disconnect advances the generation, removes the native event
listener and sends native stop even if startup is pending. A late startup result
cannot reactivate capture. A late successful startup gets another native stop
request unless a newer native session owns the bridge. Failed startup releases
ownership and stops any partially started native session, allowing a subsequent
deliberate retry.

Run the focused supporting checks from the repository root:

```sh
node --test packages/desktop-app/scripts/voice-native-handoff.test.cjs
```

These mocked transport checks exercise the actual shared store. They do not
prove physical-device background microphone capture or audible playback.
Native acceptance requires an existing authenticated chat, a fresh spoken
foreground prompt and audible reply, a second spoken prompt and audible reply
while the app is on Home/in background, return to the same persisted chat, and
explicit End stopping microphone/playback activity. Record the installed
version/build and the original video/audio/native logs. Test lock separately
from Home backgrounding. Coordinate physical validation and authorized release
with Agle; source checks alone are not release acceptance.