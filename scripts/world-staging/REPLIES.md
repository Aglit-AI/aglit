# Character replies · feasibility, 22 December 2026

Use the physical Mac for Apple Foundation Models. The enrolled macOS 27 guest on
Miki reported deviceNotEligible via SystemLanguageModel.default.availability.
All five physical Macs reported available. No model settings changed.

ReplyProbe.swift streams a fictional blacksmith's directions. Times in seconds
are first nonempty text / first snapshot reaching 60 words (60–68, snapshots
can include several words). Each row is one single request then two concurrent
ones, sorted by finish. RSS is peak client MiB from /usr/bin/time -l, including
the interpreter for swift -e, excluding shared system model services.

| Host | Single | Pair A | Pair B | RSS |
| --- | --- | --- | --- | --- |
| Brian | 5.59 / 7.74 | 1.26 / 3.41 | 4.53 / 6.80 | 172 |
| Miki | 3.99 / 5.90 | 1.19 / 2.95 | 4.08 / 6.08 | 171 |
| Milly | 5.85 / 7.83 | 1.33 / 3.31 | 4.46 / 6.68 | 171 |
| Mike | 4.46 / 6.59 | 1.46 / 3.57 | 4.84 / 7.26 | 157 |
| Agle | 4.74 / 6.67 | 1.40 / 3.40 | 4.47 / 6.93 | 153 |
| Brian, compiled launchd user job | 2.61 / 4.49 | 1.45 / 3.65 | 4.94 / 7.01 | 20 |

Two requests completed but second text consistently began after the first
finished. Budget one active generation. No saturation or pre-login measurement.

## Proposed interface (disabled)

Guest supervisor binds POST http://127.0.0.1:8081/reply. Use UTF-8 JSON
`{"characterId":"smith","persona":"Village smith","lines":["Where is the mine?"]}`.
Only server-defined IDs and personas (32 ASCII slug characters, 512 bytes).
At most six untrusted dialogue lines of 256 bytes each. Reject extra fields,
non-text, controls, oversized bodies (>3 KiB), URLs as destinations and busy
requests. Rate limit by player and globally. Use a separate framed virtio
channel with request id, bounded payload and cancel only. The host adapter
only runs a fresh tool-free session. No network, file, history, account,
prompt logging, secrets or Aglit context. Stream text/plain UTF-8 deltas
up to 60 words or 512 bytes, first text within 6 s and complete within 9 s.
Render as text. On refusal, invalid output, timeout, busy or disconnect,
cancel, discard partial text and use the written line. Keep disabled until
Apple's license, acceptable use and public service eligibility are reviewed.

## Gemini alternative · 22 December 2026

The model catalog lists Gemini via private account and team pools. No dedicated
no-charge application endpoint was verified. No Gemini calls, subscriptions,
keys, billing or new resources were used. Latency, concurrency and memory are
unmeasured for Gemini on all candidates. A model listing does not establish
rights to serve players.

[Gemini 3.1 Flash-Lite pricing](https://ai.google.dev/gemini-api/docs/pricing)
at $0.25/M text input and $1.50/M output (including thinking) gives
$0.25 per thousand replies at 400 input and 100 billed output tokens each.
At 300 billed output tokens this rises to $0.55. This excludes retries and
tax. Disable tools, grounding and caching. Use a separate business API
project with a server-only credential and hard usage cap only after approval.

[API terms](https://ai.google.dev/gemini-api/terms) prohibit clients directed
toward or likely to be accessed by anyone under 18. Use is for professional
or business development in supported regions. EEA, UK and Swiss users require
paid service. Unpaid inputs can be reviewed and used for product improvement.
Never send player data to the unpaid service. Do not enable this for a
general-audience RPG. Recheck terms, audience and privacy before any pilot.
