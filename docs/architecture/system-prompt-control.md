# OS permission prompt control

The active computer tool exposes a shared Mac/Windows interface:

- `p1_codex_computer action=inspect_system_prompt` inspects a pending OS dialog.
- `respond_system_prompt` accepts only `challenge_id` and `response: allow_once | deny`, plus ordinary tool metadata.

Registry/session authorization and unrestricted computer profiles apply before native access and again before input. Browser-only and phone calls cannot use these actions. A challenge identifies an observation, never an authorization grant.

On Mac, the provider calls the shared `DesktopService`. It uses the existing Mac adapter's window list, bounded Accessibility tree, exact-window focus, click and native input methods. Supported English prompts are SecurityAgent's one-time Keychain access dialog and the Passwords app's login-password unlock screen. SecurityAgent windows use native AX window-number binding inside that adapter because System Events can omit protected dialogs. Button actions use the existing scoped AX click without treating SecurityAgent as a normal foreground app. The adapter verifies the original Apple executable, PID and exact window; Passwords must name the executing account. Inspection never reads editable values and stops at a shallow lock-screen check when Passwords is already unlocked.

Challenges belong to one agent/session, expire after 45 seconds and can be consumed once. Reinspection, cancellation, session close and Desktop HMR invalidate owned challenges. Responses are serialized, reauthorize and compare the original redacted prompt fingerprint before each action. Unknown, replaced or ambiguous prompts fail closed. Only Allow or Deny is selected; Always Allow and persistent access changes are unavailable. Passwords exposes only the responses supported by its observed controls.

For system-password prompts, the provider reuses the existing managed system-credential lookup. This remains bound to the executing managed device and local account. A separate custom Keychain password returns `authentication_required`. Missing device credentials return `credential_not_configured`. No password input is added to the public tool.

Credential delivery uses the existing signed screen-capture/input helper. Every response first requires the helper to advertise `credentialInputVersion: 1`; older helpers are rejected before any prompt input or credential lookup. The worker redacts credential commands even with native-input debugging enabled. The native path requires the exact globally focused secure field, original PID/window and recent scoped click authorization. It checks that target before each character, replaces the field using guarded keyboard events, and optionally submits Return in the same command. It never uses the clipboard, AXValue replacement, or a broad input fallback.

Success requires observing that the original prompt is gone or Passwords is unlocked. An uncertain result returns `response_unconfirmed` and must not be retried automatically. Windows retains `secure_desktop_unavailable`; other platforms retain `system_prompt_handler_unavailable`.

## Local validation

Use the actual `DesktopService` and original native adapter with a private development profile and background recording/thumbnail maintenance disabled. Reuse the existing signed helper for JavaScript changes. Native changes require a separately signed task-local helper candidate; do not replace the installed helper or rebuild Host for this check.

On the physical MacBook Pro, the service inspected Passwords' locked screen, focused its exact window, clicked its secure field, entered an explicitly supplied credential through the guarded helper, and submitted it. The result was `responded`, followed by a fresh `no_prompt` inspection. Native debug logging was enabled and the diagnostic driver found no credential text in library logs. The validation credential was read from an echo-disabled terminal and retained only in memory. No saved password entry or credential value was read.

The same service inspected a uniquely marked temporary Keychain dialog on that Mac and responded with Deny. The original item read failed, its secret was not returned, and the fixture keychain was removed. Owned validation dialogs and launch jobs were cleaned up.

For Keychain validation, use a uniquely marked temporary item in the original logged-in GUI session and remove only that fixture afterward. SSH-only requests can fail before showing a dialog. Preserve existing dialogs and Keychain ACLs. Current macOS can require a password even when the keychain is unlocked; changing a fixture's legacy ACL password-exemption flag does not establish a password-free Allow check.
