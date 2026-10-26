# Focused iPhone input

The existing bridge `type` and `setValue` actions use `aglit_type_focused` in the bridge-owned
stdio Appium process. It targets only the explicitly supplied, already owned
session and uses the same W3C key sequence as upstream focused text input. Its
closed schema accepts only `sessionId`, bounded `secretText`, and optional resolved
`elementId`; it returns fixed
success/error text. There is no new HTTP route, device enrollment, or session
selection fallback. Selector-based `setValue` keeps its existing element/context
resolution, then uses the same protected tool and public XCUITestDriver
`setValue(text, elementId)` method. Focused input emits Unicode codepoints as W3C
key-down/key-up pairs.

The pinned upstream `appium_set_value` logs input arguments and echoes input in
results and errors. The source-owned bootstrap therefore registers a separate
tool through public `appium-mcp/core` APIs. Before loading the server it installs
a permanent, catch-all Appium log preprocessing rule. Appium applies this rule
before log events, retained history, and output sinks; keeping it for the child
lifetime also masks late driver errors. Driver log bodies are consequently
unavailable, while the parent bridge retains command/status metadata. Payload
telemetry is disabled in this child. No internal testing flag or dependency
patch is used. Missing or mismatched installed dependencies fail closed.

For authorized credentials, focus the matching system secure field and use the
control page's existing keyboard forwarding through the documented CUA keyboard
API. Do not place credentials in its visible `Text to type` field, CLI arguments,
URLs, files, screenshots, or diagnostics. Inspect the phone after an uncertain
input result before sending more input.

Installation uses the existing host bridge installer and pinned dependency on
the original physical host. A runtime-only update copies the bootstrap together
with the client/backend and retains the signed video runtime. This replaces the
bridge-owned Appium child; preserve the phone's installed app, account, and data.
Before credential use, qualify the deployed path using nonsecret focused text
and inspect its response and bounded logs. Syntax or a sessionless tool call is
not physical input acceptance.
