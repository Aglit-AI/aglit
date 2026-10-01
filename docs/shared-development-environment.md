# Shared development environment

For authenticated chat validation, select the registered employee and use its scoped `/employees/<deviceId>/chats` route on the canonical local app host. Confirm that the page uses the remote Vite shell and completes a real chat response. An unscoped page calling the local SDK is not equivalent evidence; do not loosen SDK authentication to make that route work.

Long-lived supervisors can retain both the old public origin and the higher-precedence `AGLIT_APP_ORIGIN`. The local development migration handles both slash spellings of the known obsolete origin when the selected development file explicitly opts into the canonical replacement. Custom origins remain unchanged.

Chat messages use persisted sender metadata for attribution. The task requester is not evidence of the sender; historical messages without provenance display as Unknown sender. Only an explicit human composer follow-up may resolve a pending tool approval. Scheduled messages, signed manager continuations, and employee reports must preserve the pending approval and the original task/session identity.

Terminal requests forwarded to a surviving runtime generation retain their approval lifetime. After authentication and generated input validation, the owner sends an informational HTTP 100 response before waiting for approval. The forwarder then clears its 30-second startup timer while preserving the final status, headers, approval decision, and disconnect cleanup. A pending approval is a wait state: do not launch additional diagnostics or restart services while that approval is unresolved.

Local hosted validation uses `https://console.aglit.app/`. When migrating an existing development supervisor from the obsolete `aglit.dev` defaults, set the local domain root, app hostname, public origin, and demo domain root in `.env.development` to the canonical `.app` values. The local Public API loader refreshes only those known legacy defaults when the development file explicitly selects their canonical replacements; custom overrides and production mode retain their existing precedence. Restart only the supervised Public API owner to consume updated routing, preserving the model gateway and Vite services.

The local workers consume compiled `@aglit-ai/types` origin helpers. If source and live OAuth origin validation disagree after an upstream update, refresh the shared artifact with `pnpm --filter @aglit-ai/types exec tsc --incremental` and verify the same canonical callback. Do not loosen authentication or callback validation to compensate for stale build output.

Keep team development settings in Google Secret Manager's `aglit-env-development` bundle. Authenticate with an engineering account that has secret-version access; authentication alone (including a deployment service account) does not grant access. Use `gcloud auth login` to recover expired user authentication.

Download only the approved settings needed for the feature into a new private file, then merge that explicit list into the checkout's `.env.development`:

```sh
node scripts/dev/env-manager.js download dev --keys GOOGLE_CLIENT_SECRET --output /private/path/team-development.env
node scripts/dev/env-manager.js install-selected dev --keys GOOGLE_CLIENT_SECRET --input /private/path/team-development.env
```

Use the same `--keys` list for both commands. The installer preserves unrelated assignments and comments, handles canonical dotenv quoting and multiline values, and replaces only selected assignments (including duplicates). It rejects unavailable or empty selected settings, symlink paths, and a target changed during preparation. Replacement is atomic with owner-only file permissions on POSIX. No setting values are logged. Use a real, non-symlink path for the private input file. Delete the transfer file after installation; never commit or paste credentials into task/chat records.

For an explicitly authorized transfer from an existing checkout, use `export-selected dev --keys KEY[,KEY] --output NEW_FILE` and then the same installer in the recipient checkout. Select individual settings rather than replacing an engineer's entire environment. Typical shared development configuration includes the appropriate Google OAuth client settings, SFU application/token pair, and hosted origins. Keep application credentials paired with the publisher/application they belong to; credentials for one SFU publisher cannot be assumed valid for another.

A fresh or recovery clone does not acquire ignored environment files from git. Install its required settings before starting development. The remote-KV `dev:prod` workflow loads the production environment and excludes development settings: installing into `.env.development` does not configure that workflow. The explicit `prod` installer target is available when production configuration is separately authorized.

Before replacing a local Worker, `dev:prod` checks that its effective environment includes the remote Worker signing key and both SFU settings. Missing settings fail startup while leaving the current owner running. This presence check does not establish credential validity, device trust, or successful streaming; verify those through the actual hosted product. Use local KV mode for isolated development when production-backed configuration is unavailable.
