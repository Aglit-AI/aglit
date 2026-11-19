# Managed credentials and native password migration

## Supported Aglit contract

The authoritative [password schema](../packages/types/schema/tool-schemas/passwords/p1_passwords.yaml)
and [adapter](../packages/desktop-app/api/src/services/tool/first-party-providers/system/tools/passwords-tool.ts)
expose credential lookup only. Omit `action` or use `get`:

```json
{"action":"get","website":"google","username":"service@example.test"}
```

`autofill`, `login`, `transfer_google_app_password`, and `tab_id` are not supported
by the current contract. Older instructions describing those actions or the former
isolated-world autofill engine are historical; do not restore them to work around
a failed lookup. Unknown inputs are rejected before credential lookup.

Website, application and system lookups return a credential_id. The reference
expires after five minutes, belongs to the original user, employee and chat,
and can be consumed once. The device reads the saved credential again at fill
time, so a reference does not retain its password after lookup.

- For a website, use Browser fill_saved_password with the exact owned tab, the
  intended HTTPS `expected_origin`, and a unique password-field selector. The
  browser verifies the origin and original document and fills the field without
  submitting the form. The vault label is used to look up the credential.
- For an application, use the saved credential ID with Desktop
  fill_saved_password and the exact macOS app and window containing a
  single secure password field. Aglit focuses that field and the signed input
  helper verifies it before sending the credential. For explicitly requested
  visible entry, focus the intended field in the frontmost app window and set
  `allow_visible_input: true`. This replaces the field's contents without
  submitting. The destination can display or store the value.
- For a supported macOS system prompt, use respond_system_prompt with the fresh
  challenge and optional system credential_id. The native prompt still enforces
  its current account, exact window and allowed responses.

Device passcodes and enrolled peer sharing continue to use their existing
contracts. Never echo any credential material. Verify successful sign-in on the
actual product surface after completing the login form.

Credential scopes remain distinct:

- A provider or website plus the intended username selects that configured account.
- `website: "system"` selects only the executing VM's configured local OS account.
  A requested username or another device ID cannot change the local scope.
- Omitting `website` selects the assigned managed iPhone passcode within the
  persisted session workspace and registered device assignment.

Keep existing authorization and approval checks. Knowing an account, workspace,
or device ID does not authorize credential access. Do not copy credential files,
identity material, or device profiles between physical employee hosts.

## Native saved-login boundary

OpenAI documents optional **Save to Passwords** for the private website sign-in
flow in ChatGPT Work and dots. Credentials go to the remote browser outside the
conversation; reusing a saved login for a new sign-in requires user confirmation.
A saved login is distinct from an already authenticated browser session.
See [OpenAI's website sign-in documentation](https://learn.chatgpt.com/docs/dots/computers-and-apps).

As of October 14, 2026, the Codex native Chrome API inspected in this task exposes
no saved-password or import capability; its advertised browser capability list
contains only `viewport`. No callable password-store connector is exposed in this
session. This observation is specific to the inspected runtime and does not claim
that all OpenAI products lack password storage.

Migration is blocked on a supported interface that the Aglit runtime can actually
use. Do not infer one from a product UI, inspect private credential databases, or
use undocumented endpoints. Before implementing a browser-login migration, verify
the documented interface in the target environment, preserve human/workspace/device
and destination scope, keep native confirmations, and prove the intended account
signed in without exposing the secret. Do not retire the existing lookup until
its callers have a verified replacement. VM passwords and assigned phone passcodes
remain separate requirements and are not covered by the documented website flow.
