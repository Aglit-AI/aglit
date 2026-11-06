## Core Philosophy

- Authentication and authorization are P0 security boundaries. Every remotely scoped surface must use one consolidated, deny-by-default middleware before any handler, device tunnel, cached/bundled fallback, bootstrap payload, or application shell can expose user, agent, workspace, task, chat, or device metadata.
- Route and scope identifiers (`deviceId`, `workspaceId`, `sessionId`, `employeeId`, task ids, and similar values) are routing context only. Possessing or guessing an identifier never proves authentication, ownership, membership, or authorization.
- Keep unauthenticated exceptions minimal and explicit (for example login/auth bootstrap and health). Each exception must return metadata-free output and have regression coverage proving that unauthenticated scoped requests receive `401`/`403`, never reach tunnels or fallbacks, and never mount metadata-bearing UI.
- Do not add handler-local authentication substitutes or permissive fallback logic. Extend the consolidated middleware and its OpenAPI/security contract so new and existing routes inherit the same authn/authz boundary automatically.
- Web and mobile are the primary user-facing product surfaces. Build shared chat, task, navigation, and collaboration experiences for those surfaces first, with responsive behavior appropriate to each form factor.
- Treat the desktop app as a bridge to local and managed-device capabilities, not as a third independent product surface. Desktop-specific code should provide native integration, device access, streaming, input, window/process control, and other bridge/runtime responsibilities; it must not become the canonical implementation of product UI that web and mobile need.
- Extend connected-peripheral support through the existing device-registration flow and general Host/OS USB, Bluetooth or network permissions. Do not invent a phone-specific permission switch or persisted consent layer unless requested. Keep original-device assignment and existing remote-access authorization checks on every action.
- Reuse desktop code only when it is genuinely shared or can be extracted into a platform-neutral component. Do not preserve desktop-only UX parity, add desktop-specific variants, or use Electron windows as the foundation for a web/mobile feature unless an explicit requirement calls for it.

- Backend is the source of truth for tool presentation metadata (`displayName`, `actionLabel`, `appIcon`, `toolReason`, platform context).
- UI is a presentation layer: render metadata from tool/backend responses; avoid frontend provider/domain inference or hardcoded brand mapping.
- Tool preview fixes must extend the shared presentation contract and shared preview primitives before adding tool-specific UI. Do not add frontend branches keyed by a tool id merely to change a label, icon, reason, status, spacing, or compact/timeline layout.
- Normalize current tool results into one canonical preview model at the tool/backend boundary. Confine compatibility handling for persisted legacy executions to one typed adapter; do not scatter fallback field searches, casing aliases, or metadata precedence rules through render components.
- Specialized preview bodies are reserved for genuinely specialized artifacts or interactions (for example terminal output, diffs, images, task cards, and live controls). Even specialized bodies must use the shared header, status, reason, proof, and density contract rather than creating a parallel presentation protocol.
- Timeline, compact, approval, and detail surfaces are density/layout variants of the same preview model. Pass the variant through the shared preview shell; descendants must not independently detect their container and reconstruct titles or metadata.
- A tool-presentation change is incomplete if it adds a new tool-id conditional where the backend schema or shared preview model can express the behavior. Regression tests must prove that audited backend presentation metadata renders without tool-specific inference.
- Avoid hand-built frontend API URLs when a generated typed client already exists. Prefer `@aglit-ai/public-api-client` for public API routes and generated typed runtime API helpers for remote/runtime routes.
- OpenAPI specs are the single source of truth for surfacable HTTP APIs. Add or change the schema first, then regenerate clients/types, then update callers. Do not add desktop, public, mobile, web, or remote-access HTTP routes outside the OpenAPI-managed contract.
- `@aglit-ai/public-api-client` must be generated from the OpenAPI spec surface. Do not add manual route contracts, manual client allowlists, or hardcoded public API paths when the route belongs in the public OpenAPI spec.
- Keep remote API scoping explicit:
  - device-scoped data and actions go through the remote-access device proxy (`/remote-access/api/...`)
  - user-global data that applies across all of a user's devices stays on the public API surface
  - canonical examples of user-global APIs are `/api/users/me/devices` and company-roles APIs
  - do not send user-global metadata through the device proxy just because the caller is on a remote page
- Keep behavior deterministic and explicit. If a backend can provide a value, do not re-derive it in UI.
- Each team has one workspace. Workspace selection belongs to team setup; ordinary AI/MCP actions do not expose workspace IDs or workspace-filter switches. Derive the workspace from trusted persisted session/team configuration, preserve tenant and signed employee authorization, and reject legacy caller workspace fields before side effects. Never guess a team scope by package score or freshness.
- Provider adapters transport the configured session instructions unchanged. Keep repository workflow, delegation, tool-use procedures, and model-specific prompting in the canonical agent configuration, tool schemas, or relevant skills rather than appending hidden adapter instructions. Codex config and native thread resume receive the same configured text; an empty configured prompt clears stale adapter-added instructions on resume. Runtime authentication, approvals, sandbox guards, and lifecycle enforcement remain code-owned.
- Managed employee and agent names are canonical. Device dropdowns retain the registered hardware display name (for example MacBook Pro M1), distinct from the assigned employee name. Keep routing IDs separate from display names. External maintenance operators must never inherit the receiving device employee name.
- Every chat entry point must preserve sender identity in both persisted author metadata and provider-visible context. Resolve human names from the authenticated request principal and teammate names/roles from the signed source device and current roster. A delivery flag such as `userInitiated` is not a human identity; it must not erase a known calling agent. Never substitute the task requester or manager for the actual sender. Exercise queued, live, initial-dispatch, continuation, and report paths when changing attribution.
- Incoming messages with a persisted agent author show `<Name> · Agent follow-up`, including handoffs between two tasks owned by the same agent. Assistant replies retain the agent name. Provider roles and task requesters must not determine the visible sender.
- Agent handoffs must explain the outcome and the receiving task's next action in plain language. Send them when a dependency changes, a decision is needed, or work can proceed; keep repeated inventories and raw commit hashes in the task evidence. For example: “The Stop-button fix has merged and is ready for your next web release.” Do not send compressed task numbers and build diagnostics as a user-facing status message.
- Find and read the relevant existing task before sending a follow-up. Verify its objective, current owner, status and exact chat binding; branch names, nearby tasks and shared agent identity do not establish ownership. Match the next action to that task's scope. Agent coordination does not create new user authorization or justify asking the user about unrelated work. Keep replies and handoffs to one to three short sentences when possible; put repeated inventories, raw IDs and diagnostics in source-task evidence. Use continuation only when a useful question, actionable dependency change or necessary handoff needs the recipient's attention, not as a routine status broadcast. Preserve spaces, paragraph breaks and code formatting in tool input; do not compress text into forms such as `exact5ae579ad` or `from2657`. A queued send receipt proves acceptance by the mailbox, not that the agent read or acted on it; report acknowledgement separately.
- Persist an agent message's sending conversation in `author.origin`, resolved from the exact caller-owned session and task binding. Use the sending task/Project title when that session belongs to it; otherwise use the chat title. Carry it inside authenticated continuation context or the signed delegation, never public tool arguments. Keep it out of task ownership comparisons. The header's “Sent from task/chat/Project …” link opens the exact source device, workspace and chat through authenticated history navigation; it must not start a task or infer an origin for legacy messages.

```mermaid
flowchart LR
  Source[Caller-owned sending chat] --> Binding[Resolve exact task and workspace binding]
  Binding --> Local[Authenticated local author context]
  Binding --> Remote[Signed employee delegation]
  Local --> Message[Persist author.origin]
  Remote --> Message
  Message --> Header[Sent from task/chat/Project link]
  Header --> History[Authenticated source chat history]
```

- Composer queue requests and agent follow-ups use the canonical `p1_chat` acceptance path. Persist the complete authored message before provider delivery and publish the same entry to live chat subscribers. Agent coordination is visible by default; transport/tool visibility and sender task metadata must not hide its message. Explicit private review/recovery inputs stay hidden. Coordination must preserve the receiving task owner and user pauses; mailbox delivery copies must not duplicate the persisted turn.
- Optimize for the best user outcome and the best auditability together; do not trade away strong results just to keep an implementation locally simple.
- Custom tools are orchestration layers over existing capabilities (`p1_codex_browser`, `p1_codex_computer`, APIs, MCPs, terminal, and other `p1_*` tools), not separate automation stacks.
- First-party `p1_*` tools are canonical tool IDs only. Do not create action-suffixed first-party tool IDs such as `p1_livestream_emit_frame`; expose actions through the tool input instead, for example `p1_livestream` with `action: "emit_frame"`.
- The generated OpenAPI/tool schema is the canonical spelling for every first-party `p1_*` AI/MCP input, and agents must pass those names exactly rather than infer casing from TypeScript or adjacent tools. New or migrated first-party tool parameters use `snake_case`. Do not advertise or accept duplicate aliases such as both `session_id` and `sessionId`; legacy schema-defined camelCase parameters remain valid only until that tool is deliberately migrated. Normalize to idiomatic camelCase only after crossing into an application/TypeScript API whose generated contract uses camelCase. Tool execution boundaries must reject unknown parameters before side effects so a misspelled routing or scope field can never be interpreted as an omitted field, default target, or request to create a new resource.
- Prefer the most reliable execution path for the job, which may combine direct APIs, MCPs, terminal commands, and `p1_*` tools within the same custom tool flow.
- Preserve auditability by exposing the underlying evidence, artifacts, and live streams that matter to the user; avoid parallel opaque state when existing tool outputs can be reused.
- Do not force visible-browser automation for work that is more reliable through APIs, MCPs, or terminal execution. Use those reliable paths for execution, then use `p1_codex_browser`, `p1_codex_computer`, or other user-visible tools to capture proof, surface the resulting state, and keep the workflow inspectable.
- Use the Google Docs and Google Sheets tool patterns as the model: execute through the most reliable combination of APIs and terminal/tooling, then show proof and final state through `p1_codex_browser` and reusable artifacts.
- Every custom tool should have a clear two-step contract:
  - execution path: do the work through the most reliable mechanism available
  - proof path: return the user-visible proof of what happened, usually a screenshot or live view tied to the same tab/window/session
- When a UI exists, custom tool outputs should prefer structured result data plus proof fields such as `screenshotPath`, capture/session-asset references, target IDs, and concise status. Do not make raw DOM/accessibility element inventories part of the default user-facing contract.
- Preserve proof asset scope end to end. If a proof image or frame originates from an agent session asset, keep the agent/session scoped `/session-assets/<employeeId>/<sessionId>/...` reference for UI previews, notifications, and encrypted mobile relay payloads; do not collapse it to `/session-assets/sessions/...` unless the asset truly lives in global session storage.
- Treat tasks, todos, approvals, and notifications as human-readable records that users can understand at a glance. Notification bodies should almost never be blank. Use the public ticket ID at most once, in the compact title; never surface tool execution IDs, provider IDs, raw status tokens, or duplicated identifiers. Completed todos use `✅ <Agent> finished todo (<TASK-ID>)` with the todo name in the body and proof image when available. One-off completed tasks use `✨ <Agent> finished task (<TASK-ID>)`; recurring task completions use the recurring icon (`🔁`); both use the agent's native final answer as the body. Plain chat replies use `<Agent> replied` without an emoji. Approval notifications use `<Agent> needs approval (<TASK-ID>)` with the backend-provided tool request reason in the body and expose only `Approve` and `Reject`. Input-needed notifications use `⚠️ <Agent> needs your input (<TASK-ID>: <Task title>)`, put the requested input in the body, attach the latest relevant proof when available, and expose the native `Reply` text action on iOS and Android.
- Keep text-only tool previews compact and consistent with the todo-list and terminal previews: use 10px body/detail text, 11px headings, 12px icons, tight 6px vertical padding, and the shared preview header/request primitives. Avoid `text-sm`, large cards, and duplicated action fields unless the content is a primary artifact or visual proof.
- `x_aglit_ai_tool_approval_image` is optional approval context. Use an existing session-scoped screenshot/proof asset for opaque actions such as a terminal deployment (for example, “Can I deploy the new mobile app?” with the current mobile screenshot). Render it above the normal approval preview and relay it as rich mobile notification media. Avoid it for browser/desktop actions whose existing preview already makes the target and action clear.
- Every custom tool should define a fallback ladder before failing:
  - first fallback: recover within the same target/session using the same reliable mechanism when possible
  - second fallback: switch to user-visible recovery with `p1_codex_browser` / `p1_codex_computer` through the returned native API documentation
  - final failure: return a clear structured error plus the best available proof/debug context
- Fallbacks must preserve auditability. Reuse the same tab/window/live-stream context when possible instead of creating unrelated replacement sessions that hide what happened.


## Architecture Guidelines

### Employee signatures

Employee requests authenticate directly with RSA-SHA256 against the public keys in the
owner-installed workspace `deviceAssignments` roster (`primaryLaptopPublicKey`). Exporters
enroll those keys from the reviewed managed-device registry into device-local metadata and
the public bootstrap. A missing/removed key denies access; request bodies cannot enroll keys,
and the employee verifier must never fall back to a globally registered key. No Worker
attestation or hardcoded owner identity is needed for a verified teammate request. Keep the
signed method/path/body, timestamp and replay checks, and destination key match.
The signing key must belong to the destination’s current registry-selected team;
that is the employee authorization boundary. Task/run/session IDs route operations
to the intended records and preserve user stops and approval decisions. Never use
a saved synthetic control-session delegation snapshot as another authorization gate. Update roster keys through the normal
reviewed workspace/deployment path; never copy private keys between employees.

- Favor modular stores/hooks over prop drilling.
- Keep stores focused and session-keyed where appropriate.
- Split large components/files before they grow too large; avoid piling new logic into already-large files.
- Maintain overlay/main-window parity for shared controls.

### Private SSH streaming

For private SSH, use [the source design](../../../docs/development/private-ssh-tunnel.md).
Keep the Worker private-only and owner-only, including an impersonation denial.
A successful upgrade is not a permanent authorization grant: recheck enrollment
and local viewer/owner/opt-in state during the stream. Exercise real OpenSSH plus
strict host checks through the actual stream and verify exact process exit.
When draining buffered stream data, account for WebSocket closure as well as
`readableEnded`; the latter alone missed an EOF in the local revocation probe.
Attach the client WebSocket stream before awaiting `open`: an HTTP upgrade and
first SSH banner can arrive in the same TCP read. A Tailscale-address relay
exposed lost banners that loopback-only checks missed; stress real CLI sessions
after changing stream setup.
Development tailnet routing must protect account headers with verified HTTPS;
a numeric CGNAT address alone is not network attestation. Use tailnet-only
Tailscale Serve and preserve existing configuration; never enable Funnel.
