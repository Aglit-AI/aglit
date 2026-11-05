# Remote device pairing

A new browser verifies the target computer with the existing six-digit code. It no longer asks the user to copy the computer's identity fingerprint. Account and device authorization still happen through the existing remote-access middleware before the pairing handler. Neither an email header, a device ID nor a pairing response field grants access.

The code stays on the target and in the requesting client's memory. OPAQUE (`@serenity-kit/opaque` 1.1.0, based on opaque-ke) authenticates both endpoints without sending the code or a registration record through the relay. Registration occurs locally on the target. The protocol identifiers bind the authenticated account, target device, challenge, client instance, signing public key and encryption public key. A standard HMAC with the resulting session key authenticates the returned device identity, signature and complete bootstrap transcript. Existing RSA identity verification and ECDH/AES-GCM remain in force.

The client pins an identity only after mutual code authentication, confirmation verification and signature/transcript verification. Pairing state is local and cannot be asserted by a response boolean. Existing pins and independently bundled managed-device anchors cannot be silently replaced. Unpinned legacy sessions fail closed and request code pairing. When recurring 2FA is disabled, first-time identity pairing still requires a code; a verified browser can subsequently reuse its trust normally.

Each server PAKE response consumes an attempt, even if the client abandons the exchange. The existing six-attempt and five-minute challenge bounds apply. Attempt counters and plaintext-downgrade protection persist across restart. Exchange secrets stay in memory; reset, expiry, supersession and restart invalidate them. A finish request consumes its exchange before minting credentials, so concurrent or repeated finishes cannot create another session. Ordinary pairing polling reuses the pending code; only an explicit resend resets it.

The reviewed library has a published security review: https://github.com/serenity-kit/opaque . That review is not an independent audit of Aglit's integration. The web client still trusts the delivered application code, its authenticated public-account authority and the user's local code display. PAKE protects the exchange against a relay that changes or observes protocol messages; it cannot make malicious application JavaScript or a compromised endpoint trustworthy. Device revocation, account authorization, encrypted request proofs and session expiry remain separate controls.

Local checks execute the real OPAQUE implementation, remote-session service, auth handler and browser identity verifier:

```sh
node --test packages/desktop-app/api/src/services/remote/remote-device-pairing.test.cjs
```

Checks cover wrong codes, scope/key substitution, forged principals, unknown inputs, replay/concurrency, expiry/reset/restart, attempt limits after reload, plaintext downgrade, legacy-session migration, pin replacement, transcript tampering and subsequent E2E encryption. Browser acceptance must additionally exercise the actual shared 2FA page and bootstrap manager under the application CSP. The narrow `wasm-unsafe-eval` permission permits the pinned WASM crypto implementation; JavaScript `unsafe-eval` is not enabled.

## Production and development isolation

Development launchers reject both installed production profile roots (`Aglit AI` and `Aglit Computer Use`), including descendants and symlink aliases. They replace inherited production URL schemes, SDK IPC paths and release-channel claims with the development profile's own values. Shared-data development continues to use the authenticated API; it cannot open production storage or inherit its tool socket. Existing trusted-device records remain in their original profiles.

Pairing approvals identify their owning runtime. Production loads its own local renderer even if a shell contains a development Vite URL. Each process accepts approval IPC only from its original security window; windows neither stay above other applications nor activate themselves when a request arrives.

Focused regression checks:

```sh
node --test packages/desktop-app/scripts/dev-user-data.test.cjs packages/desktop-app/electron/remote-security-window.test.cjs
```

Mobile saved sign-in, pairing keys, remote sessions and the selected device are scoped to the configured API origin. The production origin retains its original storage names; development origins use lossless SecureStore-compatible suffixes and never import production values. Switching a QA shell to `.app` therefore requires that environment’s ordinary sign-in and pairing while leaving production records intact.

Native authentication, WebView session writes and bootstrap restoration consume the same scoped key definitions. Public-session IDs, verified identity pins, enrollment certificates and pending invitations follow that origin scope too; no legacy hardcoded storage read may import production records into development. OAuth callback defaults derive from the configured API host rather than the production hostname.
