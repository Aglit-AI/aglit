---
name: google-group-email-sender
description: Aglit workspace procedure for onboarding teams to Gmail sending from Google Group aliases, including consumer Gmail and external domains; recover Send-as and OAuth failures.
---

# Google Group email sender

This skill belongs only to the Aglit workspace. Aglit employees use it to set up email for other teams on those teams' authorized devices and accounts. Do not install it into a customer's workspace, publish it as a root/general skill, or inherit it into other teams' skill catalogs. Onboarding another team does not change ownership of this skill or authorize moving their credentials to Aglit devices.

Use this for an existing Google Group address, including domains outside Aglit. A Group is a distribution address, not a mailbox or SMTP login. Google login, Group membership, accepted Gmail Send-as, OAuth permissions, and the application's sending transport are separate states.

## Establish the sender

Read the user's latest account assignments and the feature's authoritative configuration. Record the owning device, login mailbox, Group From address, Reply-To, environment and authorized recipient without secrets. Preserve unrelated signed-in accounts. Do not infer the login from the Group address or install one team's account on another team's device.

Inspect the actual feature's transport: browser Gmail, mailbox OAuth on its owning device, or delegated Workspace delivery. Consumer Gmail cannot supply domain-wide delegation. Connecting one transport does not configure another. Use the installed capability's current schema and supported connection flow.

## Configure Group and Gmail Send-as

1. Inspect the existing Group's membership, receiving and posting permissions using authorized Group/admin tools. Change only what the user requested. Membership alone does not establish Send-as.
2. In the intended mailbox's Gmail settings, inspect “Send mail as” and use its supported Add address flow if the required alias is absent. Keep the exact owned background tab/window. Confirm the mailbox identity before acting. For several employee aliases, prepare their nonsecret forms together and return each exact live link for any required user-only step; Gmail may reuse its named popup, so retain a separate owned target for each form. Do not declare an unsaved form ready.
3. If SMTP authentication is requested, use the actual login mailbox as username with the provider's required server and TLS settings. The Group address is the outward sender, never the SMTP username. Do not guess a password.
4. If an app password is required and authorized, use the account's supported creation flow. Reauthentication after Create does not prove generation; inspect nonsecret controls and resume the retained form. Keep the generated dialog open until its supported handoff succeeds.
5. When available, use `p1_passwords transfer_google_app_password` with owned source/destination tabs, exact mailbox and sender address. Use the canonical HTTPS origin required by the schema; do not silently append a slash. This native handoff fills a credential without exposing it to the model and does not prove submission or verification.
6. Before inspecting either tab again, check its current URL through a tab list without previews. A reused tab may have navigated to a generated-secret page. Inspect only nonsecret controls there; do not request full text or screenshots. Never read or copy the generated value with shell, JavaScript, clipboard helpers or generic automation. If native handoff is denied, retain the dialog/form and report the exact denial; do not switch to a script, weaken the guard or broaden policy.
7. Submit alias setup through Gmail after successful handoff. Search the already-authenticated intended mailbox/Group for the verification email and complete its supported verification. Verify that Gmail shows the alias accepted. An unsaved SMTP form or successful transfer is insufficient.

## Connect the actual email tool

Start OAuth through the tool on the mailbox's owning device. Verify the chosen Google account, requested scopes and native approvals, then finish the observed consent/recovery screens. Use configured password login only for the matching account and origin; preserve other sessions.

For local development, derive the exact callback from that running worktree. Verify both the Google client's registered callback and the application's exchange-side allowed origin. A Google redirect mismatch and an application “Invalid redirect origin” are different failures. Repair supported local configuration without allowing arbitrary localhost ports in production or copying production secrets. Start a fresh OAuth flow after a failed/consumed callback; never replay its code or state.

Verify the connected mailbox, required send capability and accepted alias through the original tool before retrying the feature. Do not cycle consent after an unchanged denial.

## Verify authorized delivery

Use the requested feature and recipient; setup alone does not authorize test mail. Before retrying an uncertain send, inspect Sent/delivery evidence to avoid duplicates. Verify the delivered message's actual From and Reply-To, its environment-specific link when relevant, and receiving/reply routing where requested. A send receipt or Group membership does not prove these boundaries.

Record verified results and concrete unresolved steps in the existing task. For invitations, preserve manager approval and invitee acceptance requirements; an unrelated Gmail message does not complete them.

## Aglit docs

Before starting, skim [AGENTS.md](../../AGENTS.md) (map + hard rules) and the
[docs topic map](../../docs/README.md). Find this skill's topic in
[docs/INDEX.md](../../docs/INDEX.md) and check [memories](../../docs/agent-guidance/memories.md)
for known pitfalls. Add new durable findings to memories, not to AGENTS.md.
