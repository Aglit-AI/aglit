# Anywhere Access security review — November 4, 2026

Scope: source review of remote pairing, client enrollment, protected HTTP requests,
private routing, and the SSH design. This is not a penetration test or a fleet
deployment attestation. Another owner is changing the device 2FA requirement;
this review does not claim that change is shipped.

## Confirmed layers in source

| Layer | Evidence | Boundary |
| --- | --- | --- |
| Device code pairing | `packages/crypto/src/remote-device-pairing.ts`; `packages/desktop-app/api/src/routers/remote-access-public-auth.ts` | PAKE binds the local code, account, destination, challenge, and client keys; the relay does not receive a reusable code verifier. |
| Device identity | `packages/crypto/src/device-identity.ts`; `packages/mobile-app/utils/mobileDeviceIdentity.ts` | Signed bootstrap identity is checked against a pinned or independently trusted fingerprint. |
| Trusted-device enrollment | `packages/crypto/src/remote-client-enrollment.ts`; `packages/desktop-app/api/src/middleware/team-enrollment-broadcast-auth.ts` | A trusted device signs the exact roster and client keys. Each destination checks its local roster and own identity before caching. |
| Broadcast transport | `packages/desktop-app/api/src/services/remote/team-enrollment-broadcast.ts`; `packages/crypto/src/managed-device-request.ts` | Each peer delivery is signed and sealed to the destination; broadcast failure does not grant access. |
| Protected requests | `packages/desktop-app/api/src/routers/remote-access-two-factor-middleware.ts`; `packages/crypto/src/request-proof.ts` | Active session token plus client-key signature over method, path, body digest, token digest, timestamp, and nonce; replay is rejected. Non-GET writes require an encrypted envelope. |
| Private device route | `docs/development/private-device-routing.md`; `docs/development/private-ssh-tunnel.md` | Public authenticated gateway routes to private device tunnels; missing private SSH transport fails closed. |
| SSH | `docs/development/private-ssh-tunnel.md` | Explicit personal opt-in, verified host key, OpenSSH encryption, current-owner checks, and session cleanup. |

## Threat conclusions and remaining gates

1. A relay-only attacker cannot derive a client signing key from a server token or
   forge a trusted computer's enrollment signature on the reviewed key-bound
   path. The destination still verifies proof. This conclusion assumes uncompromised
   client and destination software and trusted local roster/identity keys.
2. The device security-code requirement is still configurable in the reviewed
   source (`isAnywhereAccessTwoFactorRequired` and the remote-auth branch). The
   separate always-required-2FA change must be reviewed and verified through
   actual onboarding, reconnect, and enrolled-client flows before the blog calls
   2FA universal. Retained sessions and 30-day enrollment certificates also need
   explicit revocation checks after that change.
3. Review all remote control and stream upgrade entry points for the same
   destination-side key-bound principal; a signature on the HTTP middleware alone
   does not prove every transport is covered. Verify active-session revocation,
   device removal, and team-roster changes while a stream is open.
4. A compromised server can deny service, expose routing metadata, and potentially
   attack software delivery or account recovery. A compromised endpoint or
   legitimately authorized teammate can run harmful actions within their OS/VM
   authority. Use a separate VM and least-privilege team membership; signatures
   attribute requests, they do not classify intent.
5. The SSH evidence in the blog is an internal macOS canary check. Stable release,
   Windows hosting, mobile execution, and fleet-wide private-route status require
   separate installed-product acceptance.

Review method: bounded source inspection and `git diff --check`. Automated test
runners were not used under the repository's validation instructions.
