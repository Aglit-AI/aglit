---
name: aglit-provider-selection-verification
description: Verify Aglit provider and model selection across mobile setup, Host setup, and agent settings, including signed-out capabilities, login handoff, and authenticated model proxies.
---

Use the repository's current AGENTS.md and development identity guidance before accessing or editing a checkout. This skill grants no device ownership, account access, deployment, or messaging permission.

The provider/model selector must be shared across Host setup, mobile setup and agent-settings dialogs. Keep platform authentication and transport adapters separate from the shared presentation and selection policy.

Verify these observable cases with bounded checks in the current source and an authorized product surface:

- Signed out: offer providers supported by the original device's actual native authentication adapter. Allen explicitly requires Host OAuth sign-in for Muse and Antigravity; do not treat the former hardcoded provider blocks as product intent. Verify their official browser authorization, cancellation, protected credential persistence and real account model catalogs. Do not invent an authorization endpoint, substitute API-key entry or use a static model list as proof of access.
- Signed in: combine usable local accounts with authenticated, configured model-proxy catalogs. A local OAuth restriction must not hide a provider such as Antigravity when an admitted proxy actually serves it. Login alone does not establish proxy access.
- Multiple proxies: choosing a provider selects a connection that actually exposes that provider, even when it is not the first connection. Preserve an existing valid connection and model where possible. Unavailable, empty or revoked connections cannot satisfy readiness.
- Device transport support remains authoritative. The mobile shared-Codex adapter is narrower than the desktop proxy catalog; never expose unsupported phone-local providers merely to achieve visual parity. Verify remote-computer selection separately from phone-local inference.
- Setup offers Aglit login to use existing computers/models before requiring local provider OAuth. Confirm native login navigation, cancellation, restored selection and empty/unavailable-connection recovery without bypassing pairing or enrollment.
- A connected account's admitted default model permits Continue without manual model selection. Change model remains available. Invalid or missing defaults and empty catalogs must not enable saving.
- Agent settings: save, close, reopen and read back the exact provider, model, model source and connection. Check more than a successful mutation response.
- Check Host setup, mobile setup, desktop agent settings and mobile agent settings use the shared selector; verify keyboard navigation and a narrow mobile viewport.

Prefer focused compilation and actual component/product checks under repository policy. Report the exact exercised cases, source revision and remaining native/authentication gaps. A stubbed catalog verifies selection behavior, not real provider authentication, proxy inference or physical-device acceptance.


For requests to show this live or provide actual proof, use the installed phone or
native desktop Dev app. A browser component harness with supplied catalogs is only
a development check and cannot satisfy that request. Verify the original native
window/profile, real available catalog, selected connection and persisted readback.
Capture the actual app after save and again after close/reopen. Preserve active
device ownership; state concrete access or runtime blockers without substituting
a mock preview.


Before claiming local mobile HMR adoption, read the actual native JavaScript
bundle URL and the WebView renderer origin from the running client. Metro HMR
alone does not update a WebView still loading the hosted console. Use the
existing managed launcher and its explicit development renderer override; verify
the changed shared UI in the native WebView. Do not treat an unrelated isolated
Metro snapshot or the hosted production renderer as current-checkout proof.

## Aglit docs

Before starting, skim [AGENTS.md](../../AGENTS.md) (map + hard rules) and the
[docs topic map](../../docs/README.md). Find this skill's topic in
[docs/INDEX.md](../../docs/INDEX.md) and check [memories](../../docs/agent-guidance/memories.md)
for known pitfalls. Add new durable findings to memories, not to AGENTS.md.
