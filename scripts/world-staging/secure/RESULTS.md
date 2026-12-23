# Private verification on 22 December 2026

## Capacity before the new gateway

Brian, 1 vCPU and 512 MiB guest, private preview 7a0bf4e. Miki joined
four players per room over Serve. One minute per step after ramp, movement
at 15 updates/s plus combat attempts. The game rejected some hits as too
far away or unannounced. Do not equate attempts with successful combat.
Each loaded step added 1,143 asset requests. No failed transfers or
disconnects in completed samples. A Pipeline start interrupted earlier
attempts. Only completed samples are included.

|Players|Downloads|Delay median / p95 / max ms|Guest CPU %|Server peak KiB|Guest free minimum KiB|Lifetime worst tick ms|
|---:|---:|---:|---:|---:|---:|---:|
|8|0|22 / 32 / 66|9.4|71504|293220|6.85|
|16|0|29 / 40 / 62|16.5|71812|290368|26.44|
|32|0|38 / 53 / 71|26.3|73412|296196|26.44|
|64|0|49 / 64 / 79|32.9|77360|286616|26.44|
|8|1143|22 / 73 / 135|13.6|88720|184492|26.44|
|16|1143|29 / 102 / 277|27.9|85756|181676|26.44|
|32|1143|40 / 75 / 234|37.5|89024|205496|30.4|
|64|1143|50 / 106 / 324|38.2|87268|182500|30.4|

The game reports the slowest tick since boot. It cannot give per-step tick
percentiles. The first limit seen was the room creation burst from one
address. Spacing rooms two seconds apart worked. No steady-state ceiling
was reached. More RAM or a second CPU would leave more headroom but won't
remove serial contention or raise socket limits. Consider serving verified,
immutable assets from the host gateway's exact manifest with no guest mount
or path interpolation. Then repeat with multiple source addresses. The new
gateway intentionally limits one client to four sockets for play.

Earlier preview 3479262 matched 127 files (41,036,244 bytes) with concurrent
and throttled downloads. Two concurrent players received 355 snapshots each
with p95 11 and 8 ms. The title, four models and game map were checked from
Miki with manual frame advancement in a hidden tab.

## Isolated candidate

- Private temporary Serve on 18443. Normal and forged forwarding headers
  both arrived as the same single real tailnet IPv4 address, HTTPS via
  loopback. No live Funnel test. The complete Serve state was restored.
- Miki got page 200, redacted health 200, hosted configuration 404,
  7,194,864-byte hero 200 and WebSocket join. Six simultaneous downloads
  originally failed on replacement. With admission draining, all six passed
  the manifest hash check and returned full length during same-image restart.
  Health returned 200, wrong environment failed and blocked rollback left 503.
  This used an isolated restart adapter, not an installed system daemon.
- 300 stalled HTTP requests from one client in six groups of 50 spaced
  100 ms apart produced eight active upstream requests, 292 HTTP 429s and
  zero active after timeout. Another address got healthy status. In an
  unpaced burst only 121 explicit refusals were observed. TCP backlog
  failures are possible. Credentials and identity headers were absent upstream.
- Empty, oversized, noncanonical, excess credit with arbitrary log text and
  overlong unterminated serial input all ended the local bridge without
  reflecting arbitrary text. The daemon restart policy requires installation.
- The restricted guest wrote a first journey, changed it, then re-read
  the first after offline restore. Backup and restore SHA-256 matched
  b2e8160f43f38aa7d91fceb93ab9fc9c3177e1df683740de22fbe1dbfc4cb6f2.
  This was a fixture. The actual game has no verified save API yet.
