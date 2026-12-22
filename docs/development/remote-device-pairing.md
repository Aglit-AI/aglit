# Remote device pairing

A new browser verifies the target computer with the existing six-digit code. It no longer asks the user to copy the computer's identity fingerprint. Account and device authorization still happen through the existing remote-access middleware before the pairing handler. Neither an email header, a device ID nor a pairing response field grants access.

The code stays on the target and in the requesting client's memory, with an encrypted copy available to already-enrolled mobile apps as described below. OPAQUE (`@serenity-kit/opaque` 1.1.0, based on opaque-ke) authenticates both endpoints without sending the code or a registration record through the relay. Registration occurs locally on the target. The protocol identifiers bind the authenticated account, target device, challenge, client instance, signing public key and encryption public key. A standard HMAC with the resulting session key authenticates the returned device identity, signature and complete bootstrap transcript. Existing RSA identity verification and ECDH/AES-GCM remain in force.

## Mobile sign-in code delivery

New pending challenges also emit `sign_in_requested` through the existing signed, encrypted push transport. Only the challenge account's mobile installations with an active, endpoint-enrolled notification key and a previously verified session on the destination computer can receive it. A new phone cannot receive its own initial pairing code. A phone that is not paired with the computer gets nothing: only the desktop shows the approval and code.

A device is never shown the code for its own sign-in request. The requester can be another client on an enrolled phone, such as the app's embedded Console on the **Verify this device** page. That page shares the native app's client instance ID but sends a different user agent. So the computer skips a recipient when any of these holds:

- its bound session has the challenge's device fingerprint;
- its bound session's fingerprint recomputes from the challenge's client instance ID;
- its session and the challenge share a Tailscale address (100.64.0.0/10 or `fd7a:115c:a1e0::/48`). Public addresses are never compared, because NAT shares them.

The phone checks again on its side. The sealed challenge carries `requesterClientHash`, the SHA-256 of the requester's client instance ID. The app drops a code whose hash matches its own ID. It also shows no code while its WebView reports that the verification page is open (`deviceVerificationActive`, renewed every minute with a 90-second expiry).

Delivery uses the existing approval notification preference and requires notifications to be enabled; desktop approval remains available independently.

The banner asks the user to open Aglit. The challenge is encrypted separately inside the signed notification so native notification extensions cannot copy the plaintext code into OS notification history. The app verifies the current account and pinned sender, decrypts the challenge in memory, and requires **Approve sign-in** before revealing selectable code text. Switching accounts clears the dialog; backgrounding hides it and requires approval again. The original five-minute expiry applies, and the destination remains authoritative for verification, cancellation, reset and one-time consumption. Closing the phone dialog only dismisses it; it does not revoke the destination's pending challenge. A notification already delivered before cancellation/reset may remain visible, but its old code cannot verify.

```mermaid
sequenceDiagram
  participant Computer as Destination computer
  participant Relay as Existing push relay
  participant Phone as Previously enrolled mobile app
  Computer->>Computer: Create pending challenge locally
  Computer->>Relay: Signed notification with sealed challenge for enrolled phone
  Relay->>Phone: Generic sign-in notification
  Phone->>Phone: Verify account and pinned computer identity
  Phone->>Phone: Approve sign-in to reveal code until original expiry
```

Local development verification on November 4, 2026 used the actual destination session service, file storage, push service and mobile dialog source, with isolated development accounts/keys and a loopback notification receiver. Enrolled iOS and Android recipients decrypted matching codes with valid sender signatures; an unenrolled recipient was excluded. The plaintext code was absent from relay envelopes and native presentation JSON. The browser preview required approval before revealing the code, and entering that displayed code at the destination created an active session; reuse was rejected. The dialog also closed when a shortened preview expiry elapsed. Replaying the summary did not duplicate delivery, and cancellation during delayed recipient lookup suppressed delivery. The mobile parser rejected another account and an expired challenge. Physical APNs/FCM delivery, installed-app notification tapping, foreground/background restoration and account switching remain unverified; the shared QA iPhone was reserved by another chat.

The client pins an identity only after mutual code authentication, confirmation verification and signature/transcript verification. Pairing state is local and cannot be asserted by a response boolean. Existing pins and independently bundled managed-device anchors cannot be silently replaced. Unpinned legacy sessions fail closed and request code pairing. When recurring 2FA is disabled, first-time identity pairing still requires a code; a verified browser can subsequently reuse its trust normally.

Each server PAKE response consumes an attempt, even if the client abandons the exchange. The existing six-attempt and five-minute challenge bounds apply. Attempt counters and plaintext-downgrade protection persist across restart. Exchange secrets stay in memory; reset, expiry, supersession and restart invalidate them. A finish request consumes its exchange before minting credentials, so concurrent or repeated finishes cannot create another session. Ordinary pairing polling reuses the pending code; only an explicit resend resets it.

The reviewed library has a published security review: https://github.com/serenity-kit/opaque . That review is not an independent audit of Aglit's integration. The web client still trusts the delivered application code, its authenticated public-account authority and the user's local code display. PAKE protects the exchange against a relay that changes or observes protocol messages; it cannot make malicious application JavaScript or a compromised endpoint trustworthy. Device revocation, account authorization, encrypted request proofs and session expiry remain separate controls.

Verify pairing on an owned Staging device through the shared 2FA page. Check that a wrong code is rejected and a valid code opens the intended encrypted session. The narrow `wasm-unsafe-eval` permission permits the pinned WASM crypto implementation; JavaScript `unsafe-eval` is not enabled.

## Production and development isolation

Development launchers reject both installed production profile roots (`Aglit AI` and `Aglit Computer Use`), including descendants and symlink aliases. They replace inherited production URL schemes, SDK IPC paths and release-channel claims with the development profile's own values. Shared-data development continues to use the authenticated API; it cannot open production storage or inherit its tool socket. Existing trusted-device records remain in their original profiles.

Pairing approvals identify their owning runtime. Production loads its own local renderer even if a shell contains a development Vite URL. Each process accepts approval IPC only from its original security window; windows neither stay above other applications nor activate themselves when a request arrives.

Mobile saved sign-in, pairing keys, remote sessions and the selected device are scoped to the configured API origin. The production origin retains its original storage names; development origins use lossless SecureStore-compatible suffixes and never import production values. Switching a QA shell to `.app` therefore requires that environment’s ordinary sign-in and pairing while leaving production records intact.

Native authentication, WebView session writes and bootstrap restoration consume the same scoped key definitions. Public-session IDs, verified identity pins, enrollment certificates and pending invitations follow that origin scope too; no legacy hardcoded storage read may import production records into development. OAuth callback defaults derive from the configured API host rather than the production hostname.

Metro's transform cache also includes the sorted `EXPO_PUBLIC_*` environment. Otherwise an unchanged configuration module can reuse a prior export with missing or production values even when the next export supplies development values. A fresh export on November 4 reproduced this boundary: the retained bundle had undefined public configuration, while fresh transforms used `.app`. Actual dev → prod → dev exports with the environment-bound cache retained the correct API and surface origins.

Inspect the generated JavaScript before signing or compiling Hermes bytecode; build arguments alone do not establish the installed configuration:

```sh
node scripts/mobile/inspect-runtime-environment.cjs /absolute/path/index.android.bundle android https://dev.aglit.ai development
```

The inspector reads only the compiled public configuration module in an isolated VM and rejects missing or mismatched environment, account API, remote API or UI origins. It rejected the retained mixed-environment QA bundle. Passing this artifact check does not establish phone login, pairing, SSH or tool acceptance.
