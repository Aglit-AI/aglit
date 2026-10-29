# OS permission prompt control

The active computer tool exposes a shared Mac/Windows interface:

- `p1_codex_computer action=inspect_system_prompt` inspects a pending OS dialog.
- `respond_system_prompt` accepts only `challenge_id` and `response: allow_once | deny`, plus ordinary tool metadata.

Existing registry/session authorization and unrestricted computer profiles apply before native access. Browser-only and phone calls cannot use these actions. A challenge identifies an observation, never an authorization grant.

On Mac, the existing Desktop user runs a bounded Accessibility reader through the OS-supplied JXA interpreter. No Python, developer tools or downloaded native executable is required. It accepts only the system-volume SecurityAgent executable owned by that user. The supported prompt is the English Keychain access dialog with Allow, Always Allow and Deny buttons (plus optional Help), and Keychain text. Password-required variants support Deny; Allow returns authentication_required without typing or reading a credential. Only Allow or Deny may be pressed. The inspection reports allowed_responses and requires_authentication. Other dialogs/locales, password entry, persistent grants and missing Accessibility access return explicit unavailable statuses.

The native child retains the original AX window and buttons for at most 45 seconds. The challenge belongs to the inspecting agent/session and can be consumed once. Immediately before pressing, the child checks the retained window/button identities and complete visible prompt fingerprint again. The selected dialog must be the unique supported prompt and the SecurityAgent focused window. Replacement, ambiguity or expiry fails closed. AXPress is attempted once; success requires observing that original window disappear. An uncertain result returns response_unconfirmed and must not be retried automatically.

Reinspection, session close, provider disposal, cancellation and expiry stop the owned native child. The service bounds concurrent readers and never records native stderr, editable values or credentials. Windows retains the shared interface's secure_desktop_unavailable result; other platforms retain system_prompt_handler_unavailable. No Windows secure-desktop control is implemented.

## Native validation

Exercise the source service in the original logged-in Mac development user's session with a private, temporary Keychain item. Trigger the item read from a GUI launch session; an SSH-only request can fail before presenting any dialog. Match the fixture's unique item marker before responding and delete only that fixture keychain afterwards. Do not dismiss existing unrelated dialogs or change existing Keychain ACLs.

Apple documents that current macOS [ignores the old ACL prompt-selector password exemption](https://developer.apple.com/documentation/security/secaclsetcontents(_:_:_:_:)) when asking to trust an app. Changing that flag on a fixture does not establish a password-free allow check. Only a real supported prompt with no editable field can exercise that branch. No password retrieval/entry is implemented.
