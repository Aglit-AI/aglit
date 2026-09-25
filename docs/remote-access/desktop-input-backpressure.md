# Desktop mouse and keyboard latency

## Incident evidence, 2026-09-08

The running managed desktop recorded typing delivery delays up to 31,922 ms after
18:00 UTC. In the same interval, 464 text packets had median 321 ms and p95
30,748 ms; 30 key packets had median 9,255 ms. Later typing runs returned to
approximately 30–70 ms. These are persisted viewer-to-native-dispatch timings,
not video presentation measurements.

Matching input IDs in `managed-startup.err.log` locate most of two severe delays
inside localhost runtime acceptance:

| Input debug ID | Persisted dispatch delay | Localhost acceptance delay |
| --- | ---: | ---: |
| type-mtt02j2l-1541 | 30,717 ms | 26,789 ms |
| type-mtt02mvd-1581 | 31,861 ms | 26,198 ms |

The log also contains consecutive scroll requests taking 4,515–4,684 ms to accept,
followed by a click taking 3,077 ms. The supervisor previously bounded only `move`
requests. Scroll dispatch completed at socket-write time, so publisher coalescing
did not bound requests waiting for runtime acceptance. This is a confirmed queue
amplifier; it does not establish the original cause of every runtime stall.

## Pending local change

The supervisor now holds at most one in-flight request and one pending packet per
exact move/scroll lane. Moves retain the latest coordinates; scroll packets sum
their queued deltas. Scope, coordinate system, modifiers, and scroll location
separate lanes. Reliable clicks, keyboard events, and drag ordering are unchanged.
The existing volatile response timeout bounds socket lifetime and never replays
the already-written packet. All packets still pass through the existing runtime
input route and consolidated authentication/authorization boundary.

```mermaid
sequenceDiagram
    participant P as Persistent publisher
    participant S as Supervisor
    participant R as Authenticated runtime input route
    P->>S: Scroll
    S->>R: First packet
    loop While acceptance is pending
        P->>S: More scroll at same target
        S->>S: Accumulate distance in one pending packet
    end
    R-->>S: Accepted
    S->>R: Coalesced pending packet
```

## Validation status

Three focused Jest checks pass: a 1,000-packet burst preserves its total distance;
different scopes/coordinates/modifiers do not share lanes; clicks, keys and drag
events do not enter coalescing. No test workers remain running.

AGLE-2200 remains open. This source change has not been loaded into the running
supervisor. The existing local setup delegates persistent publishing to the
managed supervisor, so renderer/API HMR alone does not exercise this code. The
required gate is coordinated local supervisor replacement, then an authenticated
`https://console.aglit.app/` scroll→click→type check with matched dispatch timestamps,
fresh visual proof, and verification of bounded pending requests under a busy
runtime. The user removed the blanket physical-iPhone testing requirement on September 8.
The real local product input gate remains applicable. No production deployment or restart was performed. The owned local
validation tab 694853512 was closed.


## Authorized canary rollout

The user reiterated deployment after the outstanding local gate was disclosed.
The managed fast rollout started on September 8 at 18:58 UTC for Agle
(`6274c588cc041450`) only, from committed source
`9cc15fb5700540d17e3bb887bdefd6f473f636f2`. Unrelated dirty workspace files are
excluded. The immutable source manifest is under
`~/.aglit-ai/deploy/aglit-ai/.deploy-state/committed-source/cache-9cc15fb57005-a8c325d7f99ce3cc/`.
The runtime build passed; host transport preflight and continuous stable-alias
health checks passed before guest activation. Rollout ID is
`deploy-20260908-120151`. Activation and live latency verification are pending;
this does not retroactively establish the local E2E gate.


Rollout completed successfully at 19:09 UTC (exit 0). The active generation is
`deploy-20260908-120151-dev-base`, build `216ec3e3f88b`, from commit `9cc15fb57`.
The supervisor was restarted and its live process executable resolves to that
new generation. Independent stable-alias health returned HTTP 200 with healthy
main/remote APIs and desktop capture ready. Nine transient health failures during
controller replacement recovered. No post-rollout input records were present at
the final check, so input-latency resolution remains unverified. The deploy tool
released its lease; no deployment process was left running.
