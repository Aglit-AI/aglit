## Tool-Specific Invariants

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
- `custom_web_google`: treat HTML as hint only; prefer scoped visible text/link extraction.
- `custom_web_gmail`: verify attachments by exact filename evidence and pre-upload baseline.
- `custom_web_linkedin`: prefer OAuth API reads when token exists; keep browser fallback for unsupported paths.
- `custom_web_datadog`:
  - Run browser actions in background mode.
  - Non-mutating smoke validation path: `packages/default-workspace/src/tools/custom_web_datadog/custom_web_datadog.e2e.test.ts` with `RUN_DATADOG_KEYS_ONLY=1`.
  - `create_error_rate_dashboard_api` must run 1h provider-error query and return validation metadata.
  - `create_api_key` and `create_application_key` must persist keys into shell env files with redacted output.


## Web Custom Tool Rules

- Keep tool outputs minimal and structured.
- Prefer JavaScript evaluation and robust selectors over brittle click chains.
- Follow tab-first reliability and focus-safe navigation defaults.
- Never emit secrets in logs or structured output.
