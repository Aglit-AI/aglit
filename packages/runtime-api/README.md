# Shared provider runtime

Current workflow and tool replacements: [runtime tools and chat continuity](../../docs/agent-guidance/current-runtime-tools.md). Common follow-up discovery and reuse guidance is composed by `runtime-api/provider/prompt`; platform adapters expose the available tools.

`@aglit-ai/runtime-api` contains provider code that can execute in both React Native
and the desktop Node runtime. Its source-only CommonJS entries and declarations
require no package build and have no Node, Electron or React Native dependencies.
Consumers use exported package paths so compiled desktop output does not depend
on the source checkout layout.

## Tool execution and employee configuration

The shared harness is already the native Codex protocol wrapper. `provider/rpc`
correlates requests, `provider/codex-adapter` manages native thread operations,
`provider/codex-turn` runs a turn, `provider/prompt` composes common hints and
employee text, and `provider/approval-policy` implements shared approval policy.
Desktop's `runtime/desktop-approvals` binds the shared Node approval store to
platform session state; it is not another approval implementation.

Dynamic Aglit tools keep their original Codex `item/tool/call` pending while the
user decides. The live execution owner receives a callback and returns that
call's result. This does not require an MCP elicitation migration or stopping and
restarting the chat. There are no replacement turns or dependency waiters. Bulk
approval covers only the current pending requests. Stored approval records support
audit and reconnect UI;
a disconnected call must never be replayed merely because its card was approved.

`provider/employee-profiles` now owns the profile data store. Its storage binding
has only `read()` and `write()`. Writes are serialized, snapshot their input and
publish the new in-memory map only after persistence succeeds. Deletion keeps a
tombstone so packaged defaults cannot silently resurrect a removed profile.
The same portable module owns employee configuration validation and asset
normalization. It accepts the tool registry as a data lookup, with no filesystem
or OS inspection. The host enforces original-owner and managed-profile write
restrictions before calling the store; IDs alone never authorize a mutation.

`provider/tools` owns provider/tool registration, shared tool contracts, lookup,
preview dispatch and cache refresh. It has no filesystem, platform runtime or
dependency-injection imports. Desktop supplies provider adapters and its existing
retired/disabled-tool policy. `provider/input-schema` validates generated schemas
for both Desktop tool input and mobile native input; callers supply references
from their authoritative contract.

`provider/tools.executeToolCall` owns cancellation and deadline cleanup for a single
execution. Desktop supplies its tracked request signal; mobile uses the same
function through the shared approval executor. Native adapters receive the abort
signal and remain responsible for stopping their work. Approval waiting is outside
the execution deadline. A cancelled call is never retried or replayed.

`provider/tools.dispatchToolCall` selects only tools registered in the current
native conversation and propagates cancellation to the owning platform adapter.
Desktop supplies the authorized local execution boundary; mobile supplies its
on-device executor. Generated input validation and custom-tool approval remain
mandatory at those boundaries.

Codex owns native threads. The transcript-reference migration currently replaces
verified assistant text with references into the original Codex rollout; it does
not yet replace every tool-history row. The runtime Node history service retains one UI timeline projection
for custom-tool results and presentation metadata. New tool executions no longer
write a second full `tool-use` result file or create session-config/agent snapshots.
Detail views, result lookup and tool waits read the timeline. Oversized timeline
results have one hash-verified body behind the timeline index. Durable custom-tool
approval records remain separate decision evidence, without a copied completion
payload. Existing historical records are preserved.

`node/conversations/chat-history-service` owns device-local history scanning,
cache/hydration, session metadata updates, and timeline projection. Its storage,
approval, task and event capabilities are explicit interfaces; it imports no
Desktop services or dependency-injection container. Desktop composes those
capabilities in its small history adapter. Canonical session ownership checks,
path resolution and stored-data redaction are runtime responsibilities, applied
after transport admission. This Node implementation is not a React Native module;
mobile continues to use the portable provider session store and history policies.

`node/conversations/native-session-history` owns original-thread binding,
cold-reader limits, hydration, import coordination and scope policy. Desktop
supplies verified enrollment/source-owner capabilities and the original native
process lease. `provider/codex-history-custody` is the single coordinator used by
history reads and native process launch; those paths do not maintain separate
Desktop locks or replay native provider requests.

Conversation search indexing, deduplication and worker lifecycle also live in
`node/conversations`. Desktop supplies the admitted SQLite addon and packaged
worker path, current employee names and native-history search capability. The
worker consumes the same runtime timeline reader and canonical owner resolver;
it does not import Desktop services or copy provider transcripts.

`provider/session-todos` owns todo state transitions, proof-review/reopen records,
summary and finalization checks over a device-supplied persistence capability.
The Node todo store supplies files and UUIDs; Desktop only registers that store.
The native session store uses the same todo creation/counting functions. Executor
proof admission remains at the original tool boundary; persisted cards do not
authorize execution or create successful evidence.

`provider/session-store` owns the portable session state, tool-record projection and
merge rules, and bounded event replay. Mobile binds its persistence and native turn
runner to `NativeSessionStore`; Desktop uses the shared projection and event stream
with its runtime-api Node timeline journal. Desktop provider orchestration remains
a platform binding; the two platforms do not yet use the same orchestration class.

Desktop imports runtime timeline/config, approval journals, stream storage and
durable task state directly. The retired Desktop copies are removed; composition
adapters retain only dependency injection and native capability binding.

Reconnect cursors select frames within an already authorized employee/session scope.
The in-memory replay buffer is bounded; an expired cursor requests durable history
hydration. Text deltas do not write storage, and live video frames are excluded from
chat replay. Disconnecting a viewer releases its subscriptions without stopping
the provider turn; explicit Stop still cancels execution and approval waiting.
The shared SSE lifecycle owns observer cleanup for both platform bindings.

The Desktop and model-proxy Codex dependency and mobile embedded-source revision
are pinned to Codex 0.166.0. Source-level checks do not establish physical-device
or signed-installer acceptance of the upgrade.

Desktop's remaining EmployeeManagementService still contains authorization,
timeline projection, previews, notifications and result delivery.
Those platform bindings have not been retired. The shared data store and registry
replace their Desktop implementations; they do not bypass the remaining execution
boundary. Further consolidation must preserve approve/reject/cancel behavior and
the original execution/audit identity before removing that controller.

## Local LiteLLM and account pools

The Node runtime can run the pinned LiteLLM Python SDK over private stdio. It
does not start a public LiteLLM server. Native composition supplies a freshly
authorized account binding and the protected Python executable; request bodies
cannot override credentials, URLs, routing or callbacks. One interpreter per
invocation isolates provider globals and credentials between concurrent accounts.
Codex owns the agent loop. Aglit dynamic tools use the shared runtime approval
policy and return the original pending tool call after the user decides.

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

Copilot has an explicit native device login rather than importing the separate
Copilot CLI's Keychain item:

```sh
aglit models login copilot --json
# Enter the returned user_code at verification_uri, then poll the same attempt:
aglit models login-status copilot --attempt ATTEMPT_ID --json
aglit models list --json
```

After login, select the returned `local:copilot:...` connection and test it with
`aglit models test`. Add `--harness` after selecting it to exercise Codex itself.
The original Desktop stores its own GitHub OAuth credential using OS encryption;
only the expiring Copilot inference token reaches LiteLLM. Passive listing never
starts login. Foreground test/preference commands may restore the existing
encrypted credential, without reading vendor CLI credentials or cookies.
Ordinary login reuses the saved account; use `--reauth` explicitly to replace it.
Network or catalog failures do not silently start another authorization flow.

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

The native local Codex connection and Mac guest Codex, Grok, Claude and Muse
connections use this SDK path. Mac inference no longer creates a second HTTP
server, RSA signer or model-grant layer after the enrolled guest has authenticated.
The provider's native OAuth owner retains login and refresh custody; inference
receives an access credential in process memory. Grok subscriber OAuth uses its
CLI endpoint and required client-version headers, rather than the API-key endpoint.
Antigravity is rejected according to the shared unsupported-provider contract;
there is no legacy inference fallback. The centrally deployed model proxy and
Windows grant transport have not been retired.

Live acceptance: Grok and Gemini streamed text and real function-call/result
roundtrips passed. Gemini uses the versioned SDK base
`https://generativelanguage.googleapis.com/v1beta`. These checks exercised the
owner-checked SDK, not complete native UI registration or the Codex CLI harness.
Muse device login and nine-model discovery passed; real inference returned HTTP
402. Claude's existing native token returned HTTP 401 and its browser account
requires a paid Claude Code plan. Copilot Free passed direct device OAuth,
streamed Responses, flat and namespaced tool roundtrips, and an actual Codex CLI
test using `gpt-4.1`. No vendor CLI Keychain credential was read. Explicitly
disabled policy models are excluded; catalog entries without endpoint metadata
use the pinned SDK's known legacy chat mapping only when native account metadata
admits chat/tools. The default ranks the verified `gpt-4.1` first when admitted.
Some newer advertised models returned vendor `model_not_supported`; catalog
presence alone does not prove working access. An unrelated GitHub CLI token
exchange returning HTTP 403 does not establish a subscription limitation.
Provider fixtures are SDK
translation evidence, not live subscription or complete native-guest acceptance.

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

Configured employee instructions must pass through unchanged. Common, code-owned
guidance is explicitly composed in `provider/prompt`; platform adapters must not
append hidden or conflicting workflow prompts. Tool wrappers must validate the generated input schema
before publishing an execution or invoking a platform tool. Model event adapters
must retain provider identity rather than hardcoding Codex for proxy-backed models.

Acceptance still requires the actual mobile and desktop chat paths: text,
completed tool receipt, displayed metadata, approve/reject, stop, reconnect and
account change. A protocol initialization check alone does not prove these UI or
model journeys.
