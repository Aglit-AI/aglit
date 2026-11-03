# Team-scoped enrollment broadcast and local security controls

## Required behavior

- All computers use the normal Teams model. No separate computer category or static private fleet registry grants enrollment authority.
- Reuse Anywhere Access code pairing and its trusted, key-bound session for team enrollment; do not introduce a second team 2FA mechanism.
- Use existing signed, end-to-end encrypted team communication for enrollment broadcasts. Deliver only within the approving team.
- A certificate is bound to the team, account, client public keys and recipient computer identities. Possessing a token without its client signing key never grants access.
- Offline peers must recover without polling or waking every device; carry signed enrollment with reconnect and use bounded best-effort team delivery.
- On an employee move, remove its previous peer key from the previous decentralized team. New-team enrollment requires the shared 2FA flow.
- Existing clients retain independently established device pins and trusted keys across a team move. Trust does not override current access permissions.
- Show one shared security-code toggle in Anywhere Access and Teams. Change the backend default to enabled only after signing broadcast is supported and verified; preserve explicit user choices.
- Anywhere Access enable/disable and security-policy changes belong in user Settings, never agent settings or the public API client. Require fresh native OS authentication on the original desktop or original Host acting for its VM.
- Teams recommends the native macOS/Windows apps and VMs, using the publisher-owned store links. Explain that revocation cannot remove malicious scripts or data already stored on a device.

## Acceptance checklist

- [x] Inspect current OPAQUE pairing, E2E transport and peer-key boundaries.
- [x] Remove the special private registry dependency from the new enrollment path.
- [x] Bind certificates to an explicit team and reuse the local employee-communication key set.
- [x] Issue only after successful code pairing; verify client possession and reject expired/tampered/replayed grants.
- [x] Exercise two isolated loopback HTTP peers using production pairing/session code; enroll with the issuer offline and exchange encrypted data.
- [x] Preserve local client revocation across service restart and session cleanup.
- [x] Bound code guesses across different client fingerprints and service restarts.
- [x] Move the control into user Settings → Devices; share its security toggle with Teams settings and add the shared-setting hint.
- [x] Add the native-app/VM recommendation, canonical store links and script-persistence disclaimer to Teams.
- [x] Add fresh, body-bound OS approval to native desktop/Host mutations, with short expiry and durable replay protection.
- [x] Exercise Host-to-guest approval binding and rejection of foreign guests, changed bodies and replay using source primitives.
- [x] Exercise actual native macOS verifier availability: Touch ID was unavailable; mutation approval failed closed. Temporary app/profile stopped and removed.
- [ ] Complete signing broadcast through the canonical team transport; reject cross-team recipients.
- [ ] Ensure team enrollment consumes the existing Anywhere Access 2FA session and local peer trust is updated by that approved flow.
- [ ] Exercise team move/old-key removal while retaining an already trusted client's independent pin.
- [ ] Verify native mobile enrollment/signing on the actual app without exporting private keys to the WebView.
- [ ] Verify full original Host/VM settings mutation with actual Touch ID and Windows Hello/PIN, including cancellation and navigation during approval.
- [ ] Verify visible UI save/readback and remote/tool denial through the actual product.
- [ ] After broadcast acceptance, change the shared backend 2FA default to enabled and verify both toggles reflect the same persisted setting.

## Evidence and limits

Before team scoping, 17 focused pairing/enrollment checks passed, including two local HTTP
peers, the actual auth handler, E2E round trip, offline issuer, account/key substitution,
replay, durable revocation and aggregate code-guess limits. Re-run after team changes.
These are isolated development peers, not production employee devices. Ten selected source
files passed targeted semantic checks; changed native/router/UI files passed syntax checks.
No deployment, publication, complete native acceptance or independent security review is claimed.

Certificates expire after 30 days. Established sessions and independent client pins are
separate from pending delegated enrollment. No private keys transit the relay.
