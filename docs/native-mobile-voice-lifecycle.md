# Native mobile voice transport ownership
> Readable guide: [Voice](../.aglit/wiki/product/voice.md). This file remains the working note.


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

Native Codex Voice uses its original thread's automatic handoffs for browser,
file and terminal requests. The mobile voice session supplies that computer's
tool context as an initial developer item; recognition text never starts a
second client-side tool turn. Native speech `itemCompleted` transcript segments
are saved as ordinary user and assistant cards in the same chat. Older native
clients use `transcriptDone` until canonical realtime items are observed. Each
publisher belongs to one original thread and call, and the store requires its
active native voice owner before admitting speech. Transport and tool-turn
failures leave a visible diagnostic card without replaying the request.

Desktop and mobile use the shared native speech projection and stable Codex item
IDs. Desktop reopens the native `thread/timeline/list` history, including persisted
realtime items; only an explicit unsupported-method reply admits the older text
history API. The original native owner issues this readonly call. Never synthesize
a second provider turn from a transcript or a second speech conversation.

The composer preloads the chat renderers after its usable shell paints for text
and voice. Native initialization reuses its existing capability and does not wait
for public-chat authentication. Local submitted cards remain scoped to that same
native bridge even without an Aglit account. Voice navigation precedes saving the
presentation preference.
Voice preferences are read ahead of the tap and briefly cached for the same
employee and device; native plan reads are coalesced within one account
generation. The private Dev client needs both Metro Fast Refresh for native
JavaScript and Vite HMR for the shared WebView. Verify their served source and
update streams separately. A TestFlight installation can use this live Dev
path; its installed version alone does not establish its current source.

The existing Desktop/Mobile Pipeline acceptance workflows require the actual
[native voice and new-chat journey](development/native-voice-chat-acceptance.md).
