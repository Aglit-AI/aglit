# Native voice and new-chat acceptance
> Readable guide: [Voice](../../.aglit/wiki/product/voice.md). This file remains the working note.


Run this journey in the owning Desktop or Mobile Pipeline's existing installed-app
workflow, using its exact candidate and original device. Keep the report, timings,
captures and native receipts on that device in the original workflow task. Do not
create cloud storage or a second workflow to hold evidence. A source check, HMR
connection, successful SDP answer or completed agent task is not this acceptance.

For source repair, first verify the actual development binding: both Metro and
the shared WebView Vite renderer on mobile, and the selected native JavaScript
generation plus renderer on Desktop. Keep source and installed-candidate results
separate. Acquire the physical phone before input; preserve its app, accounts,
mini computer, tabs, original chat IDs and active work. Do not use a simulator.
For Metro repairs, also verify native-host adoption: unchanged screen updates
retain the host, while a changed host implementation replaces the stale binding.
Then exercise speech and its actual tool receipt in that adopted host. Receiving
updated JavaScript without replacing an outdated runtime closure is not a pass.
After a Metro restart, require native reload and a new current host receipt;
React Native's closed HMR socket does not reconnect automatically. A Vite
WebView update cannot satisfy that gate. Record the installed Dev build and
distinguish an installed fallback from the actual live native bundle. Exercise
the cold bundle-failure case in the owning Mobile `reconnect` workflow: retain
the usable installed UI, surface the Metro error and retry, then verify native
adoption and the spoken browser action after recovery. Keep native adapter
checks pending until that exact signed candidate has been exercised.
For private Dev HMR, require an actual changed-source refresh and `hmr-applied`
receipt from the native entry, plus the current host revision in the WebView.
An enabled HMR client, served bundle or Vite update alone is insufficient. Verify
that source older than the voice compatibility fix produces the explicit native
source message before audio starts, and that a native reload adopts the fix.
After that replacement, verify the retained desktop/browser surface still has
valid geometry and can be controlled without reopening or resizing its view.
For a Dev startup failure, capture the module/Metro error on the device and verify
that its error panel clears if loading recovers. A cached warm launch does not
establish that the original uncached startup failure is fixed. After SDP succeeds,
continue observing native realtime errors: negotiation followed by disconnection
before speech or tool events fails the voice case.
The native WebSocket can fail after WebRTC audio succeeds. On mobile, specifically
reject `no native root CA certificates found`: HMR cannot replace that Rust TLS
implementation. Require the candidate's native cohort to include the mobile CA
policy repair, then verify speech cards and an actual tool turn after SDP. Public
connections must validate certificates using the supplied trusted roots; explicit
CA file/directory overrides retain their failures and must not fall back silently.
On both Desktop and Mobile, a native voice error/close must stop the matching
audio call and show its error. Replayed failures from an earlier call must not stop
a newer call. An active call indicator with a dead native agent fails acceptance.

Record the installed native/Codex versions, served source, original device,
agent and native thread IDs, and the original screenshots and tool receipts.
Use an existing authorized voice-capable Codex account. If that account, the
microphone, audio output or device is unavailable, record Blocked rather than Pass.

1. Start a new text chat through the real button/composer. Record tap-to-composer,
   send-to-visible-user-card and send-to-first-native-response times. The submitted
   card must remain visible while initialization and history load. A blank screen
   or lost draft is a failure. An authenticated local native capability must not
   wait for an Aglit account login or a second public-chat authentication request.
2. Start a new voice chat through the real Voice button. Record tap-to-chat and
   microphone-ready times separately from provider response time. Speak a harmless
   request to open `https://example.com` in the computer's browser and read its
   heading. Observe the transcribed user card, native tool invocation, actual
   browser navigation, tool receipt and audible/visible agent reply. A spoken
   promise, audio connection, tool discovery or UI animation is not a tool pass.
3. Speak a follow-up asking for another harmless browser inspection in the same
   chat. Verify native Codex owns both turns and their MCP/dynamic-tool calls.
   Each completed utterance appears once; internal realtime delegation envelopes
   must not appear as user speech or dispatch a duplicate action. Required tool
   approvals remain in the original approval flow.
4. End voice. Confirm microphone capture and playback stop. Reopen this original
   chat from Recents and verify both user transcriptions, agent replies and tool
   receipts remain, with the same native thread and item identities. Send a text
   follow-up in this chat and observe one useful native response.
5. Repeat the affected creation path after returning to New chat. Record warm
   timings separately from the first uncached load. Capture errors, module/network
   waits, native turn start and first tool event so slow UI delivery is not confused
   with inference. Record before/after measurements; do not substitute bundle
   preparation time for user-visible latency or invent a performance pass.
6. End a call while it is still connecting, then start Voice again in that same
   chat. The cancelled start must not create a late native thread, stop the new
   call, erase its speech cards or release its tool owner. Verify the second call
   completes one spoken browser action and that End stops its microphone.
7. In a new voice-only chat, speak once, End, restart Voice, then close and reopen
   the chat. Require the same native thread ID and saved user/assistant cards.
   App speech/error cards do not prove a native rollout exists. Persist the native
   chat title before starting voice, retain the original runner through End, and
   do not replace a thread when native resume reports a missing rollout.
8. On mobile, keep the same call active with another app foreground, then with
   the screen visibly locked. Speak a harmless follow-up in each state; verify
   actual audio, native turn/tool receipts and retained transcript cards after
   returning. Phone-local calls must use native WebRTC and the native background
   audio session, just like remote mobile calls. WebView visibility must not own
   microphone or playback teardown. Native failure, End and account/runtime
   replacement must still stop the matching call without stopping its successor.

Verify native wire event names against the pinned app-server's actual receipts:
`thread/realtime/transcript/done`, `thread/realtime/item/started`, and
`thread/realtime/item/completed`. A lifecycle item alone does not disable the
legacy transcript path. A synthetic audio/native-tool probe can isolate this
protocol; label it separately from physical microphone and browser acceptance.
Check the installed native RPC allowlist as well as the upstream CLI protocol.
Mobile title persistence uses `thread/name/set` and typed follow-up steering uses
`turn/steer`; the signed candidate must admit both. On older bridges, only a
method-not-found response (`-32601`) makes voice's initial title save optional.
Keep the original live runner; surface all other persistence failures and never
replace an unsaved thread just because its bridge cannot repair that rollout.
This compatibility path is not a durable-history pass for that older binary.

In the existing focused `aglit-canary-acceptance-v2` workflows, apply only the
corresponding checks and report exactly that workflow's case. Record new-chat and
voice evidence under `send-message`, the second spoken turn under `follow-up`,
real native browser execution under `browser-proof` (or `tools` where no separate
browser workflow exists), and End/reopen/history/text continuation under
`reconnect`. Each workflow owns its own disposable chat and necessary setup; it
must not depend on a preceding workflow's conversation. All other existing
required cases still apply. Missing speech cards, lost history, absent browser
actions, duplicate turns or unacceptable blank/loading behavior fail the
corresponding case and stop dependent promotion. A blocked device remains blocked
in the same task; never replace the candidate or weaken the gate.
