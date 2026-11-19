---
name: aglit-corporate-email-login
description: Complete or debug Aglit corporate email-code login for a whitelisted account on web or physical mobile, including generated local-development codes. Use for sign-in and whitelist failures, not Google workspace connection or synthetic auth setup.
---

# Corporate email-code login

Use the application's **Login with Corporate Email** flow for the account requested by the user. A working Google OAuth login is not a prerequisite. Preserve deny-by-default authorization; an email address or claimed role alone does not grant access.

## Establish the actual target

Determine the running app, account, API origin, and device/workspace from current configuration and authenticated metadata. Keep local development and production distinct. A cached app-review login or a different device is not proof for the requested account.

For physical iPhone QA, use the paired USB device and verify the installed native build matches the JavaScript/native modules being served. Read the current screen before tapping or entering text. Verify the email field; native set-value operations may append to existing text. Clear it before replacement. Complete sign-out from the account screen when switching identities.

## Complete normal authentication

1. Open corporate email login and enter the exact requested email.
2. Let the normal demo-eligibility/whitelist check run. Inspect a denial against the registry/company allowlist; preserve exact, explicitly authorized exceptions. Do not broaden domain access or create an identity/session to bypass the check.
3. Request a code through the app. Inspect the delivery result before assuming email was sent.
4. Enter the generated code and submit once. Confirm the signed-in account and the expected workspace/device on the product surface.

Public API client route metadata determines the mount. With an API base ending in `/api`, auth routes such as `/auth/email/request-code` resolve at the origin root. Do not probe `/api/auth/...` and mistake its 401 for failure of the public login route.

If a successful Sites code submission returns to the email form, inspect the
response-cookie boundary before requesting another code. Sites requires its
host-only `__Host-aglit-sites-login` cookie. Hono preserves previous response
cookies when assigning `c.res`; normalize the owned response in place and exercise
the actual middleware locally. Verify the fresh Sites journey after delivery;
never accept a sibling's Domain cookie or weaken membership checks to hide a loop.

## Local development codes

Some local worker versions return `delivery: development-log` when Gmail send credentials are absent. The challenge is generated and validated normally; use that exact generated code, never a fixed code for a corporate account.

The local worker logs `[email-login] development verification code for <email> is <code>`. Default Wrangler `warn` logging hides this `console.info` line. When needed, start the **owned** local Public API stack with `AGLIT_DEV_VERBOSE_LOGS=1`. Inspect only a bounded tail for the exact email. Do not restart someone else's stack or change production delivery to obtain a code.

Keep passwords, tokens, and codes out of user-facing updates, committed files, screenshots shared with the user, and saved skill examples. Hold the code briefly in tool memory and submit through structured native/browser input. If a request is pending, await its result before retrying; a resend replaces the challenge.

For actual email delivery, inspect only the requested account's newest message with the exact subject `Your Aglit AI sign in code`, including spam if needed. Do not scan unrelated messages. Treat successful request-code UI as a challenge request, not proof that mail arrived.

## Physical local connection

Use an existing paired-device ingress and its exact peer/origin restrictions. Verify saved proxy fields and actual ingress traffic after changing settings; switching proxy Off can clear saved Manual fields. A development-signed iOS app may need normal internet access for Apple's first-launch verification. Restore the authorized local ingress after verification and restore original network settings when QA ends. Never disable TLS verification or loosen application auth to recover connectivity.

For app/account/workspace failures, use the repository's `aglit-remote-auth-debug` runbook. For installation and product proof, use `aglit-remote-qa` and `aglit-deploy-device-identity` as needed. Report email-code login success separately from voice, notifications, or deployment acceptance.

## Aglit docs

Before starting, skim [AGENTS.md](../../AGENTS.md) (map + hard rules) and the
[docs topic map](../../docs/README.md). Find this skill's topic in
[docs/INDEX.md](../../docs/INDEX.md) and check [memories](../../docs/agent-guidance/memories.md)
for known pitfalls. Add new durable findings to memories, not to AGENTS.md.
