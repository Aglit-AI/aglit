# Native control results and streams

Codex uses `p1_browser_use` and `p1_computer_use` through the authenticated Aglit registry. Open Browser Use and Open Computer Use are the automation backends; the model provider does not choose the driver. The registry owns admission, approvals, durable execution records, and original-result publication. Legacy tool IDs may appear in saved records but are not executable fallbacks. See [current runtime tools](../agent-guidance/current-runtime-tools.md).

## Target and result ownership

- Bind browser calls to the exact native tab and app calls to the exact native window. A duplicate URL, app selector, or active window is not a target identity. `browser.nameSession` groups task tabs; it does not identify the provider.
- The runtime rechecks the admitted employee and session before execution. Caller-supplied IDs and labels do not grant access. Audit and proof records bind the execution to the original target; native item IDs need their provider-turn namespace.
- Capture and stream actions attach the original frame for a bound target. A later recapture does not replace the original, and a screenshot does not prove continuous video. Do not replay a mutation to recover missing evidence.

## Caller adapter

`OpenAutomationProvider` owns registration and shutdown. SDK and packaged custom-tool callers use `executeNativeControl` through the authenticated registry and a configured SDK endpoint. Structured requests in the caller adapter do not re-enable retired tool IDs or relax the caller's security profile. See the [custom-tool guidance](../../skills/aglit-custom-tools/references/guidance.md) for verification on the actual product surface.
