# Provider transport behind the Codex harness

Codex is the agent harness for every admitted account model. A provider label
identifies account custody and model entitlement, not another execution adapter.
Desktop and mobile use `provider/account-model` to select the exact model from a
fresh platform-authorized account catalog. Do not infer access from model names,
substitute another provider, or reconstruct provider history into a second loop.

`litellm-account-transport` is an optional Node backend adapter for LiteLLM's
Responses endpoint. Native composition supplies an authorized owner/account
binding, a fresh catalog mapping exact application model IDs to gateway model
aliases, and an account-scoped gateway key. The transport rejects credential,
endpoint and fallback overrides in generation requests. OAuth login, protected
credential storage, account enrollment, provider entitlement and pool membership
remain backend/native responsibilities. This entry does not start or install a
gateway, provision accounts, mount an HTTP route, or enable a gateway globally.

The same Codex harness can use the current native OAuth proxy or LiteLLM as its
Responses transport. A LiteLLM model group may contain several separately
credentialed deployments; only group aliases authorized by the supplied account
binding may be selected. A gateway key must independently enforce those aliases.
Do not use an unrestricted gateway master key for customer inference.

A host using this adapter calls `dispatch(body, signal)` only after its existing
session authorization. Consume `response` as a stream and call `release()` in a
`finally` block. Abort the account lifetime signal on logout/revocation to stop
active requests; call `close()` when disposing the account. The connection and
catalog are reread before publishing the response. Never put the binding or its
key in renderer state, a guest workspace, a prompt, logs or persisted history.

## Local implementation evidence

LiteLLM 1.106.6's real gateway, a controlled Chat Completions provider, the actual
pinned Codex app-server and shared runtime entries completed a namespaced tool
call, tool-result round trip, incremental text, thread resume and cancellation.
Unknown request fields, unentitled models and revoked owners were denied before
provider dispatch. This is protocol evidence, not real-provider OAuth, physical
phone UI or packaged acceptance.

The full Python gateway measured approximately 300–320 MiB resident memory and
4–6 seconds of startup on the development Mac. These measurements are not a
phone benchmark. The mobile Linux preview currently uses one emulated CPU and
768 MiB RAM, while Codex itself runs natively. Do not make that VM or the full
LiteLLM gateway a prerequisite for mobile chat without physical-phone resource
and lifecycle validation. The shared harness contract does not require either.

## Shared accounts versus private endpoints

The current routing contract is [Model proxying and device inference](../../../../../docs/model-proxy-inference-routing.md).
Shared provider accounts expose current access credentials over authorized E2E
Remote Access; the requesting device runs LiteLLM. Custom endpoints continue to
proxy inference through their original device's private tunnel. Catalog entries
carry `provider-credential` or `private-endpoint`; consumers never infer that
choice from model names. Connection snapshots omit credential readers and their
secret results. Account pools are optional and retain multiple account logins.

## Native consumer voice accounts

Claude consumer voice uses its authenticated PCM WebSocket and same-origin tool-result POST. Desktop composition uses Electron's native HTTP request with explicit original-account cookies and implicit session cookies disabled. A body-bearing session.fetch request can replace the explicit Cookie header; it must not be used for this transport. Gemini consumer voice uses the Oxygen ProcessSession WebChannel named in Google's shipped client, including its current sandbox-named Google hostname; it is separate from the developer Live API. Native Ogg Opus output is decoded by the platform's bundled FFmpeg. The consumer Gemini protocol currently has no exposed client function-result registration; it must not be advertised as Gemini developer API tool parity.

The original-device account setup mounts a probed voice-only connection through mountNativeConsumerVoiceAccount. It exposes no text models or exportable credential. The canonical p1_system model_proxy operations voice_profiles, connect_voice, select_voice and disconnect_voice manage the owner-scoped binding. Select an exact returned browser_profile and provider; select_voice takes the returned connection_id, or null to restore model-account voice. Text account selection is independent. Disconnect preserves the browser's login.

The current desktop reader supports the original macOS Chrome profile. It verifies profile ownership and the provider's account subject, honors cookie expiry, and keeps credential decryption and authenticated requests on that device. Only profile/account identifiers and the explicit voice selection persist in Aglit. Revocation, account replacement or changed selection closes the existing call. Failed protected authentication is not automatically replayed. A rejected provider verification remains unavailable; expired binding grace, different accounts and developer API keys are not fallback credentials. Windows/browser variants and selectable consumer voice presets require separate implementation and acceptance.

Consumer voice admission does not grant Claude Code access or a text-model entitlement. Claude host-tool replies additionally require write authorization for its tool-result endpoint. A 401/403 result is reported as CLAUDE_VOICE_AUTH_REQUIRED and is not retried, replaced with expired cookies, or routed through another account. Renew only the original provider authorization through its normal protected account handoff.
