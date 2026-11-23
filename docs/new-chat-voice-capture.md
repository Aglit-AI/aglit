# New-chat voice capture
> Readable guide: [Voice](../.aglit/wiki/product/voice.md). This file remains the working note.


Web and mobile use `NewChatComposer` to listen before allocating a chat. Speak opens an authenticated voice WebSocket configured with an explicit agent, no session ID, and `transcriptionOnly: true`. The existing transport authentication and encryption checks still apply.

This connection only captures and transcribes audio. It does not initialize or prewarm a chat, resolve a chat route, save user audio clips, subscribe to chat events, or dispatch approval commands. It cannot be changed into a normal voice connection or dispatch a text message. Existing chat voice connections retain their normal configuration and routing.

The composer stays mounted while listening. Silence and whitespace finals leave it listening; Cancel disconnects capture and invalidates late results. Startup cancellation also releases a microphone or connection that finishes opening later. The first nonempty final is claimed once, capture is disconnected, and `NewChatPage` creates the session. It enables voice mode through the runtime API and submits the transcript through the existing durable pending-message flow, including its stable client message ID and selected session model/reasoning settings.

Voice capture dismisses the native text keyboard and does not refocus it when the chat opens. The recognized request remains in the durable pending-message flow until the scoped call is connected, so native reply history is seeded before the first response is produced. Audio startup errors still allow the accepted request to continue as text. Example phrases disappear after a user turn, including while chat history is being restored.

On iOS and Android, the native shell owns an active call's microphone, durable turns, reply polling, and speech. Suspending the WebView does not stop that call. The native background audio session or Android foreground service remains subject to the device's microphone permissions; Stop Voice releases its owned audio session.

## Validation

Email sign-in replaces the public-session cookie restored by the mobile shell and notifies the native session owner before navigating to the authenticated app. Otherwise, an expired native snapshot can override the new sign-in cookie during remote bootstrap. Retry connection clears the cached missing-auth result and device-list cache before checking the server again; automatic bootstrap still avoids repeated requests with known missing authentication. A failed OAuth callback continues to require normal sign-in.

Record the actual authenticated new-chat surface: Speak, a silent interval, Cancel, Speak again, a nonempty spoken utterance, the send transition, and audible assistant output. Verify that silence/cancel creates no chat and that the nonempty transcript creates one chat and one user turn. Repeat on the shared mobile surface where microphone permissions and lifecycle differ.

For latency, correlate runtime timestamps and the recording for speech end, final transcript, durable submit, first model output, and first audible speech. Separate transcription, dispatch/model startup, and audio delivery; do not infer microphone or audible-output latency from text injection or mocked tests. Existing focused composer and voice service tests cover cancellation, duplicate finals, sessionless isolation, and prohibited dispatch, but do not replace live acceptance.
