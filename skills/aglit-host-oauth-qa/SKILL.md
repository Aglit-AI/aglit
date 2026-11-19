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

Aglit app-account login is separate from AI-provider connection. For mobile app login, use [account-login return continuity](../aglit-remote-qa/references/mobile-startup-and-switching.md#account-login-return-continuity); an unsolicited provider-selection screen after account login is a routing failure, not successful provider onboarding.

## Exercise the visible steps

- **Name:** Show only the AI-name entry on this step. Check blank/whitespace-only
  names disable Continue. Enter an ordinary QA name and advance.
- **Provider:** Show the provider-logo row on the next step. Usable detected
  accounts have an Enabled badge; OpenAI also has a Recommended badge. Show the
  model selector only after the selected account is connected and has models.
  Back must restore the name; returning to Provider must preserve the in-memory
  provider/model choice. Do not save over an existing configured AI merely to
  obtain screenshots.
- Choosing a disconnected supported provider starts its existing native OAuth
  flow immediately. Verify pending and canceled flows hide the model selector,
  cancellation permits retry, and success reveals only the returned models.
  Arrow-key focus alone must not start OAuth; Enter/Space activates the provider.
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

Use the helper's standard Models API together with its per-account registry;
neither a global route nor a bundled model definition alone establishes account
access. Keep model discovery separate from qualified-default preferences.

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

Inspect the actual Responses tool envelope from Codex. MCP functions can live
inside `namespace.tools`; projecting only top-level function parameters missed
all 30 registered tools in the observed request. Preserve namespace names and
tool/action constraints while applying compatibility within each namespace. A
catalog-loaded arithmetic pass proves schema admission, not tool execution.

Use Aglit Host for all visible guest interaction. If its console blocks input,
diagnose that path without opening Tart viewers or Screen Sharing. In the
observed macOS guest, remote typing lost Shift while the guest's Accessibility
Keyboard accepted uppercase and symbols through pointer clicks in Host. Keep
credentials out of captures and logs; verify the original guest login before
using it, and clear temporary credential material afterward.

For Gemini screenshot grounding, distinguish original pixels from its native
0–1000 normalized coordinates. Request an explicit coordinate convention and
retain the screenshot width and height. For a normalized box in
`[ymin, xmin, ymax, xmax]` order, compute its pixel center deterministically as
`[(xmin+xmax)*width/2000, (ymin+ymax)*height/2000]`. Never silently scale arbitrary
computer-tool arguments or apply the conversion to already-pixel coordinates.
The observed model returned a correct native box but still returned normalized
values when asked for pixels; a prompt reminder alone was not a validated fix.

## Report and close

Report provider, account class (without unnecessary personal email), model, plan
verification, each completed gate, latency, and inspected screenshot links. Mark
unrun or blocked rows explicitly. Keep screenshots and Responses/harness results
separate from guest acceptance. Stop exact owned temporary processes and leave
unrelated apps, profiles, guests, and credentials intact. Keep a required OAuth
handoff bounded and identify its live callback process while waiting.

## Aglit docs

Before starting, skim [AGENTS.md](../../AGENTS.md) (map + hard rules) and the
[docs topic map](../../docs/README.md). Find this skill's topic in
[docs/INDEX.md](../../docs/INDEX.md) and check [memories](../../docs/agent-guidance/memories.md)
for known pitfalls. Add new durable findings to memories, not to AGENTS.md.
