## Native Codex proof

- Prefer `p1_codex_browser`/`p1_codex_computer` for registry-backed native control. Use the returned API documentation; keep bound targets in that tool's runtime. Native approval mapping must verify thread/operation metadata and the typed connector/action, after registry authorization. Browser runtimes must deny app access. Unknown native approval kinds remain denied.
- `start_stream` publishes bounded continuous original screenshots through the existing stream contract; it does not establish WebRTC playback. Check the authenticated stream API, original image hashes, expiry status, and actual viewer separately. Agle's installed macOS API rejected `getApp({windowId})`; do not assume Linux/Windows targeting applies to that native version.

- Native `toolSurface` URLs can be sanitized to an origin and omit a local port. Prefer the full native `browser_use.url` for unique screenshot binding; never infer it from executable code. In the Agle concurrent experiment, this restored all five correctly scoped proof frames.
- Use documented `browser.nameSession` for task-ticket/title group labels and verify the native `tabGroup` inventory. Continuous window capture is independent of native control; tabs sharing a Chrome window do not have isolated video. Native app selectors require one verified OS window or remain snapshot-only. Capture-frame progression is not WebRTC viewer acceptance.

When measuring native Codex browser/CUA, inspect the original result's target metadata and image before recapturing through `p1_codex_browser` or `p1_codex_computer`. Keep the exact tab/app and agent/session binding; never substitute the active tab or treat an app selector as an OS window ID. Native item IDs need a provider-turn namespace. See [the native control result bridge](../../../docs/architecture/codex-native-control-streams.md).

Measure native action time, proof projection, frame publication, and viewer delivery separately. A fast capture or replay does not establish live-stream continuity or a successful runtime migration.

## Tool-Specific Invariants

- `p1_passwords` is lookup-only (`get` or omitted action). The schema and adapter
  supersede old autofill/login/credential-transfer recipes. Read the
  [current credential guidance](../../../docs/managed-autologin.md) before changing
  password behavior; native saved-login migration needs an actually exposed,
  supported interface and must preserve VM/phone scope.

- Pending approvals block dependent mutations and reads that independently require approval. Explicitly non-mutating file, task, terminal-state, and iPhone-status reads may proceed only when their own approval policy permits them; they must not resolve, consume, or replay the original approval.
- `custom_web_google_docs` and `custom_web_google_sheets`:
  - Treat these as the canonical pattern for custom tools: reliable API-backed execution, browser-backed proof, and explicit browser fallback/recovery when auth or live verification needs user-visible interaction.
  - Successful results should leave behind both the structured business outcome and a browser proof surface on the affected document/sheet.
- `custom_meridian_app`:
  - Keep the contract minimal. `ask_meridian` should be the default Meridian path: a query, an optional `windowId`, and a result that includes screenshot evidence plus the AI response.
  - Do not return generic UI inventories such as element lists for Meridian actions unless a debugging-only path explicitly requires them.
  - Prefer one clear audit surface per Meridian action. Do not mix desktop-view and browser-view live streams for the same user-visible step when the browser-backed proof is sufficient.
- `custom_web_meshy_ai`:
  - Texturing output must resolve from created task URL or fresh library snapshot only (never source task ID fallback).
  - Keep `installNoNewTabGuard` as no-op.
  - Reuse/validate Meshy window safely; normalize string/number tab IDs.
- Search engines, news sites and other website-only workflows use `p1_codex_browser` directly. Treat HTML as a hint; prefer scoped visible text/link extraction. Do not introduce a custom wrapper when no service API is used.
- `custom_web_gmail`: verify attachments by exact filename evidence and pre-upload baseline.
- `custom_web_linkedin`: prefer OAuth API reads when token exists; keep browser fallback for unsupported paths.
- `custom_web_datadog`:
  - Run browser actions in background mode.
  - Non-mutating smoke validation path: `packages/root-workspace/src/tools/custom_web_datadog/custom_web_datadog.e2e.test.ts` with `RUN_DATADOG_KEYS_ONLY=1`.
  - `create_error_rate_dashboard_api` must run 1h provider-error query and return validation metadata.
  - `create_api_key` and `create_application_key` must persist keys into shell env files with redacted output.


## Web Custom Tool Rules

- Native Codex screenshot-only results can omit tab IDs. Duplicate owned URLs must fail evidence binding rather than use last-active routing. Direct MCP-only threads have no resumable rollout; a stable metadata scope alone did not restore Chrome's debugger after process restart on Agle. Verify both boundaries before replacing legacy providers. Native `turn_ended` requires the installed hook's `hook_event_name`, `session_id`, and `turn_id` fields; invoking it with an empty object fails.

- Keep tool outputs minimal and structured.
- Mobile page-world helpers must be self-contained source literals: app-bundler transforms can introduce helpers outside the target realm when using function.toString(). Exercise the actual minified helper, including Promise results and stale nested-frame refusal, before native packaging. Fixture acceptance does not establish WebKit/Android device support. Report page-hook availability and coverage explicitly when console/fetch/XHR properties cannot be instrumented.
- Prefer JavaScript evaluation and robust selectors over brittle click chains.
- Follow tab-first reliability and focus-safe navigation defaults.
- Never emit secrets in logs or structured output.

## Native Codex registry control

- Keep browser and computer execution in their separate services/tools. Native focus uses a saved stream target and current registry authorization; do not route it through legacy browser ownership recovery. Task labels and target IDs are correlation only.
- A persistent native REPL is one native turn. Keep per-call audit IDs separate; changing turn metadata for every call clears Codex handoff marks. Send the documented Stop hook with the actual native turn on graceful/idle cleanup.
- Use the bounded capture action for exact tab identity and current app window title. Do not parse arbitrary execute output as a trusted target receipt or choose an app window by list order.
- Persist the native frame transport marker, tab identity and stream type in snapshots as well as live events. Otherwise a reloaded viewer can dispatch the wrong focus/input transport.
- A deferred execution receipt is not completion. Wait/read the original execution; never retry a possibly completed native mutation to obtain a result. Report stale registry completion separately from native action evidence.

- When comparing native and legacy controls on one target, legacy input invalidates the native observation. Refresh the native AX state before input; include that required refresh in task timing. Compare legacy `fast: true` as well as default enriched view, and distinguish fresh screenshot timestamps from cached frames.

- Compare batching against batching: existing `run_sequence` versus one native REPL call with the same assertions and original screenshot. Require a completed result, not merely a non-error pending receipt. Native batching alone does not provide the sequence API's idempotency or structured per-step audit contract.

- Retired tools must be excluded from generated active catalogs, bootstrap registration and MCP discovery, and rejected before interceptor side effects. Keep historical schema IDs only for saved records; replacement IDs never override security profiles or restriction contexts. Do not retain an executable fallback after an explicit full sunset.

- Use the shared SDK native-control adapter for structured custom actions, not a retired registry ID. Keep one authored adapter and package it into custom runtimes. DOM input plans must inspect read-only, then use native click/fill APIs; do not bypass evaluation restrictions. Verify actual page state and original proof through both the adapter and packaged client. macOS app binding is app-scoped: compare the private capture window receipt before input, and reject mismatches.

## Installed tool upgrades

Application version is separate from installed custom-tool provenance. Inspect the
winning loaded descriptor/schema/entry hashes and the actual generated contract;
source presence or an app upgrade alone does not prove a tool migration. Never
refresh the whole installed catalog to repair one stale tool. Use the content
baseline/conflict report and reviewed exact-hash scoped refresh described in
[installed action-tool refresh](../../../docs/architecture/installed-action-tool-refresh.md).
Preserve local edits and unrelated tools, retain the original backup, and verify
the original action on the authorized product surface without duplicate sends.

Native acceptance readers must follow the actual generated response and audit writer contracts: canonical task identity is `task.id`, and ordinary audit metadata need not repeat the execution filename or session-directory identity. Validation rejected before tool admission has no executed tool audit; retain its actual authenticated SDK response separately and preserve the original request binding. Source and type checks cannot establish a dynamic wire contract: verify the first real read-only audited call before proceeding to mutations.


## macOS system prompt validation

Use the existing `DesktopService` observation, focus and native input path for system prompts; a parallel JXA reader or a successful raw key event does not prove that path. Follow the shared computer tool's inspected challenge and `allowed_responses`. SecurityAgent may omit its windows from System Events and synthesize a changing NSRunningApplication launch date; use native AX window-number binding and existing scoped AX clicks inside the desktop adapter. Every response requires the helper's advertised guarded-input capability and exact globally focused secure field. Keep passwords out of public arguments, files and logs; an explicitly supplied local validation password belongs only in memory. Verify prompt disappearance or Passwords unlock without reading saved secrets. Use uniquely marked temporary Keychain fixtures in the original GUI session and preserve unrelated prompts and ACLs. See [the prompt-control contract](../../../docs/architecture/system-prompt-control.md).
