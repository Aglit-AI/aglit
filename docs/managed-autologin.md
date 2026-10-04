# Managed local autofill and autologin

`p1_passwords` supports `autofill` (fill only) and `login` (fill and request one
form submission). These use the authenticated native Chrome bridge and an
isolated-world function in the exact requested tab's main frame. Passwords are
never tool arguments, model output, generated JavaScript strings or screenshot
proof. The result reports field fills and submission, not successful authentication.
Legacy `get` remains available for existing integrations and device passcodes.

## Use

```json
{"action":"autofill","website":"https://accounts.google.com","username":"service@example.test","tab_id":42}
```

Use `login` to separately approve submission. Each invocation needs the normal
human tool approval; neither the auto-approve agent setting nor claimed IDs bypass
the tool's `approvedExecution` check. For multi-step sign-in, call again on the same
owned tab and origin after the first step finishes. There is no background page-load
login, active-tab fallback, credential cache, iframe fill, OTP/MFA automation or
CAPTCHA interaction. An unavailable or unsafe form returns a fixed, secret-safe
failure. Use the ordinary visible browser recovery flow when a site is unsupported.

## Credential policy

Provision an `autofill` policy on an account in the existing private managed-device
accounts file, alongside an origin-keyed provider credential. Never put this file
in the repository. This synthetic example contains no usable credential:

```json
{
  "deviceId":"assigned-device",
  "accounts":{
    "service@example.test":{
      "autofill":{
        "enabled":true,
        "userEmails":["owner@example.test"],
        "workspaceIds":["authorized-workspace"],
        "origins":["https://accounts.google.com"],
        "allowSubmit":false,
        "expiresAt":"2026-12-31T00:00:00Z"
      },
      "providers":{
        "https://accounts.google.com":{"password":"SYNTHETIC-PLACEHOLDER"}
      }
    }
  }
}
```

`allowSubmit: true` permits login, while each execution still requires approval.
Set `enabled: false` or expire the policy to revoke access. The policy must match
both the persisted authenticated human email (`remoteAuth`, email/user auth mode)
and the saved session workspace. API-key-only sessions, legacy local sessions
without a human principal, environment credentials and unscoped records are denied.
Existing provider aliases such as `google` do not authorize origin-bound fills.
The store's device ID must match the current device; ambiguous account matches fail.
A policy is provisioned credential authority; knowing workspace/device IDs is not.

```mermaid
sequenceDiagram
  participant U as Authenticated user
  participant T as Password tool
  participant C as Private managed credential store
  participant B as Native Chrome bridge
  participant P as Approved main-frame origin
  U->>T: Approve exact autofill or login action
  T->>T: Validate inputs and saved user/workspace
  T->>C: Select unexpired exact-origin policy
  C-->>T: Local credential
  T->>B: Credential function arguments
  B->>P: Isolated-world visible form detection and fill
  P-->>B: Boolean outcome only
  B-->>U: Secret-free tool result
```

## Threat model and limits

Exact HTTPS origins include the port; sibling domains, subdomains and IDN
lookalikes receive no implicit trust. Credentials in URLs, non-origin website
inputs and trailing-dot hosts are rejected. Both form and submitter destinations
must stay on the approved origin and target the same frame. Password forms must
use POST so browser history/network URL logs do not receive password query strings.
Hidden/inert fields, duplicate forms, new-password forms and account mismatches are
rejected. Checks repeat after input/change handlers before releasing the password
or submitting. Recording is refused, no debugger fallback is used, and native
credential actions are never automatically replayed on timeout. The privileged
action is not exposed through content-script/runtime messages.

Authorized origin scripts necessarily receive values entered in their own form;
this is an intended credential-consumption boundary, not protection against a
compromised authorized site. Shadow DOM, form-less widgets, cross-origin SSO
handoffs, and unusual account chooser text need explicit browser recovery. Policies
must authorize each origin separately. No claim of login completion is inferred from
submission. The current action needs an authenticated human session; migrating
legacy task sessions or widening credential authority is a separate operation.

## Upstream learning and maintenance

Reviewed Bitwarden's official architecture and online client code on October 4,
2026: collection is separated from selection and filling; field qualification,
frame scope and account lifecycle are explicit. Aglit's implementation was written
independently. No GPL code, Bitwarden assets, fork or third-party runtime dependency
is incorporated. Upstream references are design/security review inputs rather than
vendored sources requiring code updates:

- https://contributing.bitwarden.com/architecture/deep-dives/autofill/
- https://contributing.bitwarden.com/architecture/deep-dives/autofill/generating-fill-scripts/
- https://github.com/bitwarden/clients/blob/main/apps/browser/src/autofill/services/autofill.service.ts
- https://github.com/bitwarden/clients/blob/main/apps/browser/src/autofill/services/collect-autofill-content.service.ts
- https://github.com/bitwarden/clients/blob/main/LICENSE.txt

Tools and Integrations owns policy provisioning and this engine's security fixes.
Review upstream autofill advisories when updating the bridge, translate relevant
failure modes into Aglit's synthetic regressions, and use normal managed-extension
version/identity gates for delivery. Never blindly port an upstream patch.

## Verification

Run the two focused Node test files serially, with existing workspace dependencies
on NODE_PATH if using an isolated checkout. They exercise the real form function,
real password adapter with mocked infrastructure, policy/consent switching and the
native handler. `credential-autofill.browser.test.cjs` additionally exercises the
same function in Chromium's isolated world with synthetic HTTPS pages intercepted
locally, including multi-step forms. It starts and closes its own browser and never
uses live accounts. `managed-autologin.benchmark.cjs` reports local latency and model
round-trip counts for synthetic flows; it does not claim production token or
end-to-end latency measurements.
