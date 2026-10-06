---
name: employee-email-setup
description: Set up or recover an employee's Google mailbox OAuth, group sender address, and email tools; verify real sending and reply routing.
---

# Employee email setup

Use this skill when onboarding an employee, connecting Google/Gmail, repairing sending, configuring a corporate or group From address, or diagnosing an invitation email that did not arrive. Account Management login, group membership, mailbox OAuth, verified Gmail Send-as, and the application's outbound transport are separate states. None proves the others.

Keep setup in the existing task. Record the intended employee, owning device/workspace, login mailbox, outward-facing email address, target environment, observed blocker and evidence. Do not declare email ready until the relevant checks below pass.

## Establish the intended account and transport

1. Read the employee/team's authoritative configuration and the user's latest corrections. Distinguish the real login mailbox from the employee/group alias. A Google Group address is not a Google login or SMTP username. Preserve Workspace owners and unrelated authenticated sessions; configure each mailbox only on its authorized owning device. Do not copy credentials or reusable tokens between teams, devices, or environments.
2. Discover the installed Gmail/Google capability and inspect its current schema. Use the provider-native callable when exposed; for an Aglit custom tool, use `p1_custom` `describe`/`get_schema` and its supported invocation. Prefer the matching email/account tool; if it is absent, use the application's supported connection settings and the native background browser. Do not invent tool actions or a consent URL. When a tool returns an owned OAuth or fallback tab, recover that same tab instead of starting a separate flow.
3. Identify the exact sender path used by the requested feature. Gmail custom-tool OAuth, a scheduled email reply, and a Public API invitation may use different credentials. In this repository inspect `packages/public-api/src/worker/team-access-worker.ts` and `gmail-send-service.ts` for invitations. A declared option or logged-in browser does not prove the implementation consumes an OAuth token. Check development configuration for presence only; never print secrets, inject browser tokens, copy production credentials, or silently switch to production.

## Finish OAuth with supported tools

1. Invoke the intended tool's supported connection/recovery flow and inspect its result. Reuse the authenticated owning mailbox and exact background tab/window. Check the account shown on Google's chooser; do not select the first account automatically.
2. For the expected Aglit Google consent flow, inspect and complete Advanced/continue to Aglit AI when offered, the “You are signing back in to Aglit AI” Continue screen, and the required permission checkboxes. Read the requested scopes and account before confirming. Follow native approvals; do not approve your own request or add unrelated permissions.
3. If login is needed, use `p1_passwords` autofill/login with the matching HTTPS origin, explicit tab and configured mailbox. Enter credentials only on that login page. Retrieve a verification code from the already-authenticated correct mailbox before asking the user. Inspect visible challenges and attempt supported recovery; stop at genuinely unavailable credentials or user-only MFA.
4. Retry the original email tool once after successful consent and verify its connected account and required capability. A consent screen dismissal, green connection badge or successful Google login is insufficient. Inspect any exact error before another retry; do not cycle consent or broaden access after a denial.

## Verify the employee address

- Inspect the intended Google Group's membership and permitted posting identity through authorized group/admin tools or the native browser UI. Preserve existing owners and other members. Group membership enables receiving/posting policy; it does not create a mailbox or a verified Send-as identity.
- Inspect Gmail's “Send mail as” for the authenticated sending mailbox or the connector's supported alias-list capability. The required employee address must be verified/accepted before sending. Use the supported alias setup and its verification message; search the correct group/mailbox for that message. Never treat an unsaved form as configured.
- If Google requires SMTP authentication, use only the actual mailbox's supported SMTP credential flow. Do not enter the group alias as a login, invent a password, or assume an app password exists. Create/use an app password only within the authorized mailbox policy and a supported flow; never expose it.
- For a generated Google app password, first inspect the advertised `p1_passwords` schema. When `transfer_google_app_password` is available, use its owned source/destination tabs, exact mailbox and intended Send-as alias. The approved native handoff validates Google Account identity and Gmail SMTP/TLS settings, fills only the password field, and returns metadata without submitting. Do not read the generated value through generic JavaScript, screenshots or chat, rename fields to evade redaction, or paste `[REDACTED]` into a form. Keep the existing generated dialog and unsaved form while recovering missing runtime support. Confirming Add Account and the alias verification message remain separate steps; transfer success is not proof that sending is ready.
- Public API service-account delivery requires a real Workspace mailbox authorized for domain-wide delegation and its accepted Send-as address. Consumer Gmail OAuth is a different transport. Missing service-account configuration or an implementation that ignores OAuth is a code/configuration blocker: repair the owning sender integration within scope or coordinate its existing owner. Completing browser OAuth cannot repair that mismatch.

## Prove readiness and finish the requested flow

Use the actual requested feature and target environment. A user's request to send to a named recipient for a stated purpose authorizes that send; setup alone does not authorize unsolicited test emails. Check prior delivery/Sent state before retrying an uncertain send.

For an authorized test, record a unique subject/recipient, delivery status and message/thread identifier. Inspect the actual delivered message's From and Reply-To and the mailbox's Sent evidence; a Gmail API receipt alone does not prove recipient delivery or the displayed sender. Verify receiving through the intended group and reply-to-task routing when those are part of the employee's role. Do not fabricate a recipient reply.

For team invitations, test direct manager invite → delivered email → authenticated invitee acceptance, and ordinary member request with reason → manager approval → delivered email → invitee acceptance. Verify no invitation email is sent before approval. Preserve pending requests and avoid duplicate sends. An unrelated Gmail message or a template preview does not prove the invitation flow. Inspect the acceptance link's environment as well as its destination; a local-dev email linking to production cannot prove local acceptance.

Report each checked boundary as verified, failed, blocked, or unverified. Retain original evidence and unfinished acceptance steps in the task. Send genuine external blockers to the assigned manager within the existing task; ask the user only for a specific unavailable credential or required user-only action after supported recovery. Finish independent authorized work while that dependency remains open.