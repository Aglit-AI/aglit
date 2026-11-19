---
name: staging-cost-measurement
description: Measure Aglit Staging usage and production-equivalent costs by service, including one-hour or before-and-after deploy windows, without adding instrumentation to the request path. Use for Staging bills, cost regressions, per-seat projections, and the engineering and operating costs of deployment options.
---

# Measure Staging costs

1. Verify the live Staging revision, host, and active bindings using [the Staging runbook](../../docs/development/staging-environment.md). Aglit Staging currently runs a private `@aglit-ai/server` with local Miniflare bindings. For a post-deploy comparison, start the window after the new revision and all clients relevant to the change are live. Record UTC start and end, observed revisions, normal workload or deliberate test traffic, and any rollout during the window. Use the same duration and comparable workload for the baseline. Measure local Dev separately when asked. Compare the source and active bindings for the measured revision with the live revision before carrying forward any cost driver. If a route, client, binding, or workload changed, use current counters for that part. Keep earlier measurements labeled as historical, with their revision and window, and state which findings still need a live check.
2. Read existing usage counters or provider dashboards at the boundaries, or query their existing aggregates once for that interval. Use [the read-only R2 helper](scripts/r2-window.py) for Staging's local R2 when no complete operation counters exist. Run it on the verified original host. It reads the row-ID high-water marks at the start and scans only the newly allocated range at the end. Keep the start snapshot and report outside the shared source tree.

   ```sh
   umask 077
   PYTHONDONTWRITEBYTECODE=1 python3 /absolute/path/to/r2-window.py snapshot "$HOME/.aglit-ai/staging/server/r2" > "$report_dir/staging-r2-start.json"
   # At the end of the requested window
   PYTHONDONTWRITEBYTECODE=1 python3 /absolute/path/to/r2-window.py compare "$HOME/.aglit-ai/staging/server/r2" "$report_dir/staging-r2-start.json" > "$report_dir/staging-r2-window.json"
   ```

   Report this as new retained objects by purpose, a lower bound on write operations. Overwrites, deletions, failed writes, reads, list operations, and billing-period storage are outside it. An unavailable, replaced, or over-budget database is incomplete coverage. For an elapsed window without a saved start, prefer the existing usage aggregates. Label any retained-object retrospective estimate and avoid broad scans of a live database.

3. Report one row per active service or binding, with usage, evidence quality, direct charge when observable, and equivalent production cost when the inputs support it. Break out dominant routes or purposes from existing aggregates and distinguish the Public API from the notification sidecar when counters allow. Use these meters where applicable.

   | Service | Usage to report |
   | --- | --- |
   | Workers | Requests and CPU milliseconds by worker. Whole host process CPU and HTTP wall time do not establish Worker CPU. |
   | Durable Objects | Requests, billed duration, and SQLite rows read or written when available. Show WebSocket request and hibernation assumptions where they affect billing. |
   | KV | Reads, writes, deletes, lists, and stored bytes. Count bulk operations per key and count reads below the request cache. |
   | R2 | Class A and B operations, storage by class, and retrieval where billed. Break out notification, employee delegation, relay, and login-state writes when observed. |
   | Cloudflare Realtime | SFU egress from provider byte totals. Direct WebRTC media contributes zero Realtime egress. Price any separately operated media relay using its own meter. |
   | Other active services | Verify configured queues, databases, realtime, messaging, or payment providers and use their own available meters. Flag sandbox activity and inactive bindings explicitly. |

4. Keep actual charges, production-equivalent variable estimates, and any monthly projection separate. Local emulated bindings incur $0 in direct Cloudflare usage charges. List separately billed providers when they apply. Include any fixed plan minimum once. State allowances shared with other workloads, billing-period rounding, and which meters are unavailable. An hour at a given rate only supports a clearly labeled conditional monthly projection. For a question about current Staging usage, lead with the observed cost by service for the requested interval and its coverage. When current meters are unavailable, say that before showing a separately labeled historical comparison. Use actual usage over the interval as the basis for a production-equivalent amount. Show a measured subtotal when the full amount cannot be supported, and leave unmeasured charges unpriced. Check the current official [Workers](https://developers.cloudflare.com/workers/platform/pricing/), [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/), [KV](https://developers.cloudflare.com/kv/platform/pricing/), and [R2](https://developers.cloudflare.com/r2/pricing/) terms before pricing.

## KV and Realtime collection

- For Dev and Staging builds that include the local KV counter, read `[LocalKvUsage]` batches from the original server log. Each entry covers `startMs` through `endMs` for one Worker isolate and contains only binding, operation, and count. Add complete batches inside the evaluation window. The Public API and notification-capability Worker count binding calls, including failed attempts. Durable Object internals, host processes, unflushed tails, and isolate restarts are outside coverage. The counter writes no KV, R2 or Durable Object records.
- For hosted usage, run [the read-only Cloudflare collector](scripts/cloudflare-usage.cjs) with a Cloudflare account analytics token supplied through the existing private credential mechanism. It returns Worker invocation counts, R2 operation types, KV operation types, and SFU egress bytes. Pass inclusive, completed UTC days. By default the rows cover the account. An optional `AGLIT_COST_KV_NAMESPACE_ID` gives namespace operations and daily storage. Optional `AGLIT_COST_SFU_APP_ID` scopes the SFU rows.

  ```sh
  node /absolute/path/to/cloudflare-usage.cjs ACCOUNT_ID START_UTC_DAY END_UTC_DAY
  ```

  Use the account’s [Billable usage dashboard](https://developers.cloudflare.com/billing/manage/billable-usage/) for actual overages and its invoices or subscriptions for fixed fees and credits. Record the billing-cycle dates. Use GraphQL analytics for traffic attribution. Identify sampling, scope, and time-window differences when reconciled totals differ. Check Cloudflare's current [Realtime pricing](https://developers.cloudflare.com/realtime/sfu/platform/pricing/). Verify which providers are configured for the selected environment and measure video at the viewer.

## Seat projections and implementation costs

- Confirm the workload and time base before scaling. Carry forward user-reported always-on usage as 24 hours per day, or 720 hours in a 30-day month, and label it as reported. Measure actual video bytes and route mix on the selected Staging or self-hosted client using [WebRTC viewer telemetry](../aglit-webrtc-debug/SKILL.md#viewer-telemetry). Record the observation duration and viewer and seat counts. Host, tailnet, and account totals have different attribution. Do not treat a whole-environment rate as one seat or a short network sample as a monthly video average.
- Price the observed service totals first. If video bytes, paid relay share, or a seat denominator are missing, state what was observed and leave the usage-based projection open. Label any comparison workload as a scenario and state its total bytes, time, seats, and route split. Use the provider definition of billable egress. Apply shared allowances and billing rounding once per account.
- For each architecture option, state the one-time engineering effort and QA scope, recurring fixed costs, charges that scale with devices or bytes, and which existing code or infrastructure it reuses. Confirm the live control route and media route independently. The [self-hosted reverse relay](../../packages/server/README.md#connect-a-desktop-outward) carries authorized API traffic and signaling. WebRTC carries desktop media over direct ICE or TURN. Reusing the API relay can change tunnel spending. A separately hosted TURN service changes who carries and charges for relayed traffic. Size it from measured throughput, concurrent relays and egress. Include idle authorization reads or billed relay runtime where applicable.
- Translate an explicit profit-to-cost requirement into a budget. For revenue R and desired profit greater than k times cost C, use C < R / (1 + k). Include payment fees and hosting in an all-cost budget when the user includes them. State any unknown cost drivers and estimate engineering labor in person-days when no labor rate is supplied.

Keep measurement work off the serving path. Reuse bounded existing logs and counters. Use one start and one end read for a live window. Avoid full traffic capture, per-request logging or writes, new indexes on live databases, continuous sampling, and new cloud bindings or services. Store aggregate counts, actual time bounds, revision, source and pricing assumptions in the requested report. Keep credentials, request bodies, raw object keys and user identifiers out of it.

## Aglit docs

Before starting, skim [AGENTS.md](../../AGENTS.md) (map + hard rules) and the
[docs topic map](../../docs/README.md). Find this skill's topic in
[docs/INDEX.md](../../docs/INDEX.md) and check [memories](../../docs/agent-guidance/memories.md)
for known pitfalls. Add new durable findings to memories, not to AGENTS.md.
