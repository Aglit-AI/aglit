# Chrome Remote Desktop access

Use this guide for an already-authorized connection to an original managed computer. A saved PIN or an online device entry does not grant access to another computer, account or service.

## Identify the target

Refresh the authorized device registry and the owning task before taking input. Match the registered device to its original physical host, OS account and existing Chrome Remote Desktop computer entry. Preserve other tasks' input, pending approvals, open sign-ins and running work.

Try the current installed `p1_computer_use` interface first. If it cannot perform the authorized operation, use the existing Chrome Remote Desktop connection to that same verified computer in the authenticated browser profile. Initialize `p1_browser_use` with its documented API and keep an exact tab handle. Keep work in the background unless the user requests foreground control.

## Retrieve the matching credential

Passwords is organized by website or app. For Chrome Remote Desktop, look under `remotedesktop.google.com` and select the exact computer/account entry. A computer's OS login password, the Chrome Remote Desktop PIN and a VM guest password are separate credentials even when an owner has chosen similar values.

Use `p1_passwords` for an existing explicitly scoped record. For example, a device-scoped shared record uses `action="get"`, `website="remotedesktop.google.com"` and the exact registered device ID as `username` when that is the record's established key. Do not guess a different account or treat a device-default lookup as authoritative for the website entry. An unavailable enrolled source is different from a missing record.

Before requesting a credential, read the retained exact-device access instructions on their original owner:

- Windows controller: `C:/Users/shiki/.aglit-ai/managed-device-access/AGENTS.md`.
- Original Mac controller, when present: `/Users/allen/.aglit-ai/managed-device-access/AGENTS.md`.

Verify the current controller identity and path through its existing authorized connection. Do not assume either path exists, use an unrelated credential found there, or copy a private access file into another device or the synchronized repository. Check the matching existing Passwords entry through supported protected access if the scoped lookup is unavailable.

Keep long-lived values in the scoped credential store. Do not ask the user to send a PIN in chat. Shared AGENTS.md files, this guide, task descriptions, source files, scripts, command arguments, logs, screenshots and reports must not contain the values. Where protected provisioning is unavailable, record that limitation and leave provisioning unfinished rather than creating a plaintext workaround.

## Enroll a new PIN through Keychain
1. On the authorized Mac, have the owner create a password item in Keychain Access. Use a distinct item name and the exact registered ID of the Remote Desktop computer as its account. Enter the PIN only in Keychain Access's protected Password field.
2. On the Mac holding the item, call `p1_passwords` with `action="create"` (or `action="update"` to replace an existing entry), `website="remotedesktop.google.com"`, `credential_source="keychain"`, `keychain_item` set to the item name, and both `username` and `keychain_account` set to that device ID. Confirm the intended team before sharing. The arguments carry only item metadata; leave any native Keychain access approval to the owner and do not grant persistent access as a shortcut.
3. Use `get` for the same website and device ID to check that a protected fill reference is returned. Do not reveal or read back the PIN.

## Connect and verify

1. Reuse the original connection tab when available, or open `https://remotedesktop.google.com/access` in the same authenticated browser profile. Select the verified computer entry and inspect the resulting target name and authentication prompt.
2. Resolve ordinary account selection and consent using the existing authorized account. For a PIN prompt, use only its matching saved PIN through a supported protected input route. Focus and clear the correct field, enter once and inspect the result. Do not save the PIN on a new device or enable persistent access as a shortcut.
3. If authentication fails, distinguish an input-routing failure from a credential rejection before another attempt. Do not guess values or cycle accounts.
4. After connection, inspect the actual remote desktop and verify the original host/account before acting. Exercise one harmless, task-owned input and observe its effect. A connected status, screenshot or tool acknowledgement alone does not prove working input.
5. Complete the authorized task on the original installation and VM. Preserve identity, account state, credentials and approvals. On completion, release task input and close only task-created temporary connections that are no longer needed.

## Recovery and handoff

A passkey or biometric prompt is not automatically a user-only blocker. Inspect the supported system-password alternative for the exact original OS account, retrieve its scoped credential and use the existing protected native authentication control. Preserve one-time challenges and native approvals.

If the protected adapter fails, inspect the original execution and use an existing authorized recovery route to the same computer. Do not change transports to evade a scope denial, enter secrets through logged code, use shell UI automation, reset credentials, weaken authentication or change access grants.

After the applicable supported routes have been tried, report the exact unavailable capability once. If direct user input is required, ask the user to complete the already-open protected field and confirm completion; do not request the secret again. Preserve the pending sign-in and unfinished task. Keep this input limitation separate from the requested application's setup and acceptance status.

## PIN fill regression check
On a controlled HTTPS page, use a disposable credential scoped to that exact host and the selector `input[type=password]`. Start with seventeen hidden matches and one visible, enabled, writable top-document password field. Protected fill should fill only that field and must not submit it. Hide the last field and expect `no_visible_match`. Show two eligible fields and expect `multiple_visible_matches`. With no eligible field and a visible cross-origin iframe, expect `cross_origin_frame`; this reports an inaccessible frame, not a confirmed PIN field. A same-origin blank iframe should still yield `no_visible_match`. No failure should change a field. Repeat with a different expected origin and confirm the fill is refused. Use a fresh protected reference for each check and never read back a filled value.
