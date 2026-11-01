# Shared provider runtime

`@aglit-ai/runtime-api` contains provider code that can execute in both React Native
and the desktop Node runtime. Its source-only CommonJS entries and declarations
require no package build and have no Node, Electron or React Native dependencies.
Consumers use exported package paths so compiled desktop output does not depend
on the source checkout layout.

## Local LiteLLM and account pools

The Node runtime can run the pinned LiteLLM Python SDK over private stdio. It
does not start a public LiteLLM server. Native composition supplies a freshly
authorized account binding and the protected Python executable; request bodies
cannot override credentials, URLs, routing or callbacks. One interpreter per
invocation isolates provider globals and credentials between concurrent accounts.
Codex remains the tool execution and approval owner, including namespaced tools.

`provider/account-pool` and `provider/response-tools` contain selection/cooldown
and function-schema projection extracted from the existing model proxy. Both
paths consume these shared policies. `node/providers/model-account-pool` adds
owner-scoped pools, expiry checks, credential-revision-aware cooldowns and bounded
session/response affinity. Failover is allowed only before a response is exposed;
stateful Responses continuations remain on their original account.

Create, select and test a pool through the existing local CLI control channel:

```sh
aglit models pool personal --name 'Personal accounts' --connections local:ACCOUNT_A,local:ACCOUNT_B
aglit models prefer local:pool:personal
aglit models test --connection local:pool:personal --model MODEL_ID
aglit models test --connection local:pool:personal --model MODEL_ID --harness
aglit models publish --connection local:pool:personal --model MODEL_ID
```

Pool membership is persisted in the existing owner SQLite settings with revision
checks. Sharing a pool uses the existing per-model opt-in, Remote Access
authorization, security-code policy and E2E channel. Credentials stay on the
serving device. The existing model-sharing settings list configured pools.

`provider/expiring-credentials` is the shared access-token cache policy. The
existing private Codex guest token handoff uses it: initial bootstrap, expiry
(with 60 seconds of clock skew), or an explicit provider rejection may call the
native token broker. Healthy reads reuse the access token; concurrent renewal
requests share one exchange. Every read still validates the original native
owner, account selection, private connection and actual guest session. Refresh
tokens remain with the original native owner. Tokens without an authoritative
expiry are not cached indefinitely.

This cache is currently wired into the private source-development Codex handoff.
It does not yet turn registered Remote Access model endpoints into provider-token
issuers; those endpoints still carry inference. Cross-device token delivery and
the remaining providers need their own native admission and parity checks.

Build the `litellm` venv using Desktop's existing Python setup/bundling scripts.
Its SDK dependencies are pinned with hashes in `python/requirements.txt`.
LiteLLM's core is MIT licensed; this integration uses no Enterprise features.
Provider subscriptions and API usage retain their own billing and access rules.

The original local Codex connection now uses this SDK path. Grok, Muse,
Antigravity and Claude OAuth helper-backed connections retain their existing
transport until equivalent provider-specific behavior is validated; a generic
API-key fixture does not prove subscription OAuth parity. The centrally deployed
model proxy has not been retired.

Focused local checks:

```sh
node --import tsx --test packages/runtime-api/src/node/providers/model-account-pool.test.ts
AGLIT_TEST_LITELLM_PYTHON=/absolute/path/to/litellm/bin/python node --import tsx --test packages/runtime-api/src/node/providers/litellm-account-transport.test.ts
```

## Current extraction

- `provider/rpc`: request IDs, response correlation, deadlines, late response
  handling, transport write failures and generation reset. Both the mobile Codex
  connection and desktop native Codex conversation use this implementation.
- `provider/codex-config`: existing desktop reasoning and service-tier defaults.
  Desktop's old module re-exports this entry for existing callers. Mobile has not
  changed its model defaults.

Supply an authenticated transport's `write` function. Call `receive` for incoming
responses and `reset` on disconnect, account revocation or shutdown. Reset rejects
pending work and clears timers without reusing IDs. Server requests are never
consumed as responses: approval and authentication requests remain visible to the
platform's existing policy owner. Timeouts do not authorize a retry or cancel a
provider operation; callers retain their existing cancellation and late-result
recovery semantics.

## Remaining migration

The desktop provider directory cannot be moved wholesale: it imports process,
filesystem, native plugins, registry grants, persisted mailbox state and desktop
services. Keep these as injected platform adapters. Account custody, native
sandbox authorization and user approval must remain deny by default.

Mobile's `sessionStore.ts` currently builds labels and pill metadata for
`mini_computer.local_tool`. Its browser uses `MobileVitreApproval` native alerts,
while web renders canonical pending approval records. Neither discrepancy is
fixed by sharing RPC. The next extraction needs to publish canonical backend
presentation and approval records from the tool execution boundary, route native
decisions through the existing generated approval operations, and reuse the web
preview shell. Preserve foreground-only native interaction and exact tab,
account, chat and tool-execution binding when doing so.

Configured instructions must pass through unchanged; do not add hidden workflow
prompts in this package. Tool wrappers must validate the generated input schema
before publishing an execution or invoking a platform tool. Model event adapters
must retain provider identity rather than hardcoding Codex for proxy-backed models.

Acceptance still requires the actual mobile and desktop chat paths: text,
completed tool receipt, displayed metadata, approve/reject, stop, reconnect and
account change. A protocol initialization check alone does not prove these UI or
model journeys.
