---
name: aglit-host-oauth-qa
description: Validate Aglit Host AI-name and provider setup steps, OAuth account readiness, authorized model choices, and Codex harness computer use. Use for Host onboarding and model-settings QA, rather than general remote-app or release QA.
---

# Host OAuth QA

Verify the rendered Host flow and the native account-to-model path. Start with
[flow and provider references](references/flow-and-providers.md), which includes
requested reference screenshots. Those images document the UI at capture time;
produce fresh evidence for the revision under review.

## Establish the target

Identify the checkout/revision, platform, owned Host development profile, and the
requester's exact account email for each provider. Resolve ambiguous email
spellings before selecting an account. Account assignment grants no access to
another person's profile or device. Preserve existing provider connections when
trying a different account; use a separate protected account-check profile.

Use the [development validation skill](../aglit-development-validation/SKILL.md)
for local launch and native guest prerequisites. A request to run this QA skill
does not authorize packaging, signing, deployment, purchases, or accepting new
terms. Reuse authorized development surfaces; do not create replacement employee
VMs or bypass storage admission. Preserve the original VM and inspect actual
startup/runtime results; host free-memory estimates are not a bootstrap gate.

## Exercise the visible steps

- **Name:** Show only the AI-name entry on this step. Check blank/whitespace-only
  names disable Continue. Enter an ordinary QA name and advance.
- **Provider:** Show the provider-logo row and model selector on the next step.
  Back must restore the name; returning to Provider must preserve the in-memory
  provider/model choice. Do not save over an existing configured AI merely to
  obtain screenshots.
- Prioritize accounts with usable credentials. Selecting a disconnected,
  expired, setup-required, or unsupported provider must not retain another
  provider's selectable model or enabled Continue/Save action.
- Check one keyboard traversal and a narrow window (about 480 px) as well as the
  normal desktop width. Provider labels, status, focus, and the primary action
  must remain usable. Do not treat browser resizing as physical-phone QA.
- Distinguish **Continue** in full setup from **Save settings** in the dedicated
  accounts-only development surface. Saving account settings must not launch a
  VM. Verify a visible success state and reopen to check persistence.

Capture and inspect fresh screenshots of Name, the connected-provider row/model,
and a disconnected or unavailable provider. Keep routine run captures in the
owning task's artifact storage. The small bundled images are explicitly requested
instructional references, not a destination for ongoing QA dumps. Exclude auth
codes, callback URLs, tokens, account pickers, and unrelated windows.

## Prove account and runtime readiness separately

For each authorized, available provider, record these gates independently:

| Gate | Required observable result |
| --- | --- |
| OAuth | Matching account completes the real provider flow; native storage is protected. A browser “success” page alone does not pass later gates. |
| Catalog | Fresh authenticated account data admits the offered model IDs. Static library model definitions alone do not prove entitlement. |
| Default | The default belongs to that account's current catalog and the qualified model set. Record plan/free-quota evidence separately; HTTP 200 does not prove a free tier. |
| Inference | A bounded synthetic request through the actual OAuth adapter returns HTTP success and the expected answer. Keep errors classified by their observed stage. |
| Harness | The same account/model completes an actual Codex invocation through the proxy, with recorded provider/model and transport result. Direct Responses success does not prove this. |
| Computer use | In the original isolated guest, the agent observes the desktop, performs a harmless requested action, and verifies its visible result. Screenshot grounding alone is only a partial check. |
| Agent settings | The real settings surface lists only account-authorized choices, persists a valid choice, and the next real chat uses it through the Codex harness. |

Use synthetic prompts and task-owned UI content for model checks. Start with a
small exact-answer request, then an owned screenshot, then a bounded guest action.
Measure latency and record timeouts per model. A single successful screenshot
answer is not sufficient evidence for a universal computer-use default.

Refresh the catalog on the actual settings path. Verify an unavailable account
clears choices and blocks dispatch. For expiry/revocation checks, use a disposable,
explicitly authorized QA connection and the supported credential lifecycle; do
not revoke the user's working primary account or forge owner/session receipts.
Never log real tokens or hand them to the renderer or Codex child. The native
adapter owns credentials and refresh; model IDs and sanitized readiness cross the
UI boundary.

Exercise both full agent settings and the compact chat **Models** panel. The
compact panel previously used a separate static list and a privileged tool call;
checking the shared selector alone missed that product path. Save a different
account-admitted model, reopen the panel, and verify the next invocation's model.
Reject unknown inputs and another agent's selector before any write.

Run the real agent tool set after a small harness probe. Provider schema parsing
can reject nested action unions even when arithmetic and image-only probes pass.
Keep action constraints intact in transport compatibility changes and retain
backend validation. A source development guest must route by its selected
account, rather than infer the upstream provider from its Codex harness.

## Report and close

Report provider, account class (without unnecessary personal email), model, plan
verification, each completed gate, latency, and inspected screenshot links. Mark
unrun or blocked rows explicitly. Keep screenshots and Responses/harness results
separate from guest acceptance. Stop exact owned temporary processes and leave
unrelated apps, profiles, guests, and credentials intact. Keep a required OAuth
handoff bounded and identify its live callback process while waiting.
