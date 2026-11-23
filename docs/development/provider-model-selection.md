# Shared provider and model selection
> Readable guide: [Model proxy](../../.aglit/wiki/product/model-proxy.md). This file remains the working note.


Host setup, native-mobile setup, desktop agent settings and native-mobile agent
settings render CustomerProviderModelSelection from host-setup-shared.
Adapters own account discovery, authentication, persistence and native transport;
the component owns the provider controls, keyboard navigation and model field.

Setup adapters admit local providers from native capabilities and supported OAuth
policy. Blocked integrations are hidden. The runtime adapter adds providers from
authenticated, available model-proxy catalogs; a local OAuth restriction does not
exclude the same provider served by an authorized proxy. Provider clicks retain a
valid connection or select a connection that actually serves that provider.
Unavailable connections and static model lists are not proof of access.

Mobile setup offers the same existing-model account-login link as settings.
That native handoff returns to account/computer discovery; it does not manufacture
a connected local provider or copy another computer's credentials. Phone-local
shared inference remains limited by its current shared-Codex transport. Selecting
a remote computer uses that computer's admitted provider catalog.

A connected account's valid saved model is retained; otherwise its admitted
default is used. Setup puts a valid default behind optional Change model controls.
An empty catalog or invalid default cannot satisfy setup readiness. Settings keep
the model field visible for deliberate changes.

## Shared tool boundary audit (November 5, 2026)

The shared desktop/remote model selector and Model proxying panel now invoke
`p1_system` through `useToolsAPI`. Read actions use `action: model_proxy_read`;
mutations use `action: model_proxy`. Both take `model_action` and share the
same owner-scoped backend implementation. Using a field named `operation`
would override action-based approval classification, so it is deliberately absent.
The retained agent model HTTP adapter and tool share `agent-model-settings.ts`.

The audited name, system-prompt, approval, global-skill, skill-notes and Codex
memory panels now use `get_agent_settings` / `update_agent_settings`. Their HTTP
adapters share `agent-settings.ts`. Mobile model selection uses the model tools;
its native bridge dispatches these settings actions to the existing native
implementations. Native phone acceptance remains unverified.

Physical Agle source-app UI verification on November 5 passed: Account → Model
proxying → Add endpoint → Load models from the real Apple Foundation Models
loopback adapter → Save → close/reopen → Delete. The UI test caught and fixed a
null endpoint_id sent during creation. Independent tool readback after deletion
confirmed the temporary FM entry was gone and the original preferred connection
and published model were retained. Anywhere Access was disconnected, so this
check does not establish remote inference or native-phone acceptance.

API-key entry, OAuth/account bootstrap, billing checkout/account deletion, and
OS-authenticated Anywhere Access also use protected transports. Review those
boundaries individually: do not turn their authentication or OS consent into a
model-callable bypass. Local custom endpoint tools never accept provider secrets
or enable remote access.

Remote smoke check before integration: console.aglit.app/devices remained at
its loading shell; the browser reported the Vite React preamble missing in
StartupErrorBoundary.tsx before settings mounted. This is a blocked web UI
result, not a passing remote operation. Physical iPhone input remained reserved
by the voice task; no phone UI acceptance is claimed.
