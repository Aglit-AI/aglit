# Desktop model-proxy credentials

Managed Codex launches always select the healthy local signed gateway after provider routing,
including when an earlier routing step resolved a public API OAuth token. They replace that
intermediate environment with the local endpoint and dummy local credential; upstream identity
remains the signer's responsibility. If the signer is unavailable, the launch fails before
starting a provider. A previously resolved OAuth token must not bypass this requirement.
Other adapters still use the credential resolver below and require separate migration/validation.

Automatic task and employee-report wakes may have no request-scoped model token. The desktop resolver uses this order:

1. Explicit request-scoped bearer token.
2. If desktop fallback is forbidden, return no token immediately.
3. Explicit `AGLIT_PUBLIC_API_ACCESS_TOKEN` bearer token.
4. Existing desktop user OAuth, refreshed through `UserOAuthRouter` when needed.
5. Only in an unmanaged non-production runtime without a remote device ID: mint a local-development token using the actual local worker signing secret and local user identity.

Managed device identity keys authenticate devices. They are not the worker HMAC signing secret and cannot mint model-proxy bearer tokens. The resolver never reads `codex-proxy-secrets.env`, including the path selected by `AGLIT_CODEX_SIGNED_PROXY_ENV_FILE`. A managed runtime must not reinterpret `AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY` as worker signing material. Either `AGLIT_MANAGED_DEVICE=1` or a configured remote device ID blocks the local-development signer.

```mermaid
flowchart TD
  R[Resolve model credential] --> Q{Request bearer present?}
  Q -->|Yes| T[Return bearer]
  Q -->|No| F{Desktop fallback allowed?}
  F -->|No| N[Return no token with diagnostics]
  F -->|Yes| E{Explicit bearer env present?}
  E -->|Yes| T
  E -->|No| O{Desktop OAuth refresh succeeds?}
  O -->|Yes| T
  O -->|No| M{Managed runtime or device ID?}
  M -->|Yes| N
  M -->|No| D{Non-production and actual worker secret?}
  D -->|Yes| L[Mint local worker token]
  D -->|No| N
```

An absent OAuth session reports `missing_active_desktop_oauth_session`; refresh failure reports `desktop_oauth_token_unavailable`. Managed fallback denial also reports `managed_device_identity_is_not_model_proxy_credential`. The result has a null token and source, rather than a syntactically valid bearer signed with an unrelated device key. Diagnostics never contain credential material. Recover the existing desktop OAuth session or supply an authorized request bearer; do not copy the worker signing key to managed devices.

Focused regression coverage lives in `model-proxy-token.unit.test.ts` and the token-resolution cases in `provider-request-handler.test.ts`. Runtime acceptance additionally requires resolving against real packaged OAuth storage and completing the autonomous wake through the product; unit tests alone do not establish that gate.
