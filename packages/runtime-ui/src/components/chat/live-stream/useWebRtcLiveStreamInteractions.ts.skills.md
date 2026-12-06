---
name: Preserve remote stream keyboard ownership
kind: code
target: packages/desktop-app/src/components/chat/live-stream/useWebRtcLiveStreamInteractions.ts
description: A real production desktop-stream click gives printable keyboard input exclusively to one explicit remote target.
---

# Preserve remote stream keyboard ownership

## Preconditions

- Use the authenticated `console.aglit.ai` production route with one live desktop stream.
- Select a neutral remote Terminal window that is not displaying Aglit AI or another recursive stream viewer.
- Record the exact device, workspace, chat session, stream, WebRTC session, and display identity.
- Generate one unique harmless marker for this run.

## Journey

1. Wait for advancing remote video frames and ready reliable and volatile input transports.
2. Click once inside the remote Terminal text area and confirm the click is dispatched to the explicit target identity.
3. Allow the outer chat composer or reasoning dialog to hold or regain DOM focus without clicking outside the stream.
4. Type the marker using real keyboard events.
5. Confirm the marker appears exactly once in the remote Terminal and nowhere in the outer composer, reasoning dialog, or page shortcut handling.
6. Change or remove one required stream target identity and confirm input is rejected until the new stream is explicitly clicked.
7. Record click-to-visible-frame, typing-to-visible-frame, pointer dispatch, frame pacing, CPU, and memory measurements.

## Reconnect lease journey

A backgrounded tab may reconnect with a new provider viewer session. The active hello may reclaim the
lease automatically only when every connected viewer identity resolves to the current owner account.
A second account remains denied until an explicit Take control action. Inactive viewer leases remain
reserved for ten minutes so normal browser suspension does not turn one user into a competing owner.

```mermaid
sequenceDiagram
  participant Tab as Returning tab
  participant Host as Desktop publisher
  participant Other as Other account
  Tab->>Host: inputControlHello(new viewer session, same account)
  Host->>Host: Verify sole connected account matches lease owner
  Host-->>Tab: inputControlState(hasControl=true)
  Other->>Host: inputControlHello(different account)
  Host-->>Other: inputControlState(hasControl=false)
  Other->>Host: takeControl
  Host-->>Other: inputControlState(hasControl=true)
  Host-->>Tab: inputControlRevoked(viewerSessionId=Tab)
  Tab->>Tab: Close stream, show "Someone else took control" + Reconnect
  Tab->>Host: Reconnect = new viewer session + takeControl
```

### Take control boots the previous holder

Take control is not only an input hand-off. The host sends `inputControlRevoked` naming the viewer
session that held control (or, while the seat is reserved for an account, that account's viewers),
drops it from the connected list and ignores its later packets. That viewer closes its stream session
and stays disconnected, even when it is the same account in another tab or on the phone, so no old
viewer keeps watching under a stale "<email> is controlling this desktop" banner. Its Reconnect
button opens a new viewer session that takes control back. The direct WebRTC host's collaboration
room sends the same notice.

## Ordering invariants
- Reliable click, type, clipboard, and key actions remain serialized for one explicit stream target across the viewer fallback, host connection, and runtime dispatch layers.
- A slow-dispatch watchdog may report latency, but it must never release a queue while the underlying input action is still running.
- Managed Windows input reuses one acknowledged PowerShell bridge; an uncertain timeout fails closed and must never replay the same click, key, or type side effect through a new process.
- Reliable queues are bounded and recover after an action failure. Independent stream targets use independent queues, while volatile move, drag, and scroll samples may still be coalesced separately.
- Retries with the same `inputDebugId` join the existing dispatch and must not create duplicate input side effects.

## Required evidence

- Before and after screenshots from the real production stream showing the neutral Terminal target.
- The unique marker visible exactly once in the Terminal and absent from outer page inputs.
- One persisted click and one persisted type action with matching explicit target identity, `inputDebugId`, and `seq`.
- Rejection evidence for an ambiguous or changed target.
- Viewer/host latency, frame pacing, CPU, and memory measurements from the same run.

Unit tests, component fixtures, self-recursive viewers, local-only routes, and dispatch logs without the visible remote marker do not satisfy this journey.
