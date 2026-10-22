# Flow and provider references

These screenshots come from the actual local Host development surface on
2026-10-22, using the OAuth feature working tree based on `9c82e1f75b`.
They show the accounts-only surface, not a deployed release or a completed guest
installation. Recheck the current source and rendered UI before treating any
status or model name as today's expectation.

## Name, then provider

The setup sequence separates the AI's name from its provider/model choice.
Full setup also includes native mini-computer preparation. Reference names such
as Lucas are editable sample content, not required account identities.

![Name your AI step](../assets/name-step.jpg)

The next step contains provider images, connection status, and models for the
selected account. Connected accounts appear first. This capture has a live Grok
connection and its account-approved default; do not hardcode that model into QA.

![Provider and model step with connected accounts](../assets/provider-step.jpg)

A provider without a usable connection offers the relevant connection action and
keeps its model selector and save/continue action disabled.

![Disconnected provider state](../assets/disconnected-provider.jpg)

## Provider and account coverage

“Target” describes the requested product coverage, not a claim that every provider
currently supports third-party use or offers a free tier.

| Provider / option | Account coverage to exercise | Expected handling |
| --- | --- | --- |
| ChatGPT / Codex | Existing valid ChatGPT OAuth, missing login, expired login | Preserve the existing baseline and valid account; label it ChatGPT in the row. |
| Grok | Explicitly assigned xAI/Google-linked OAuth account; available and exhausted quota | Use the authenticated Grok CLI account model catalog. Choose defaults only from qualified, currently admitted models. Verify the account's actual plan before calling it free. |
| Muse | Muse Code/Meta Model API OAuth; account with and without an eligible plan | Muse Spark and Muse Wonder are separate model choices only when actually admitted. Free consumer Meta AI access does not establish Model API/Muse Code entitlement. Stop before checkout or payment without explicit authorization. |
| Antigravity | Explicitly assigned personal Google account; Workspace/enterprise account when assigned | Verify project binding and inference after OAuth. One account's success cannot establish another account's eligibility. Keep technical results separate from provider usage restrictions and the current shipping decision. |
| Custom | Visible deferred option | Keep unavailable while the requirement remains OAuth-only. Do not introduce a URL/API-key exception. |
| Claude | Assigned Claude account with an eligible subscription | Test direct Claude OAuth through CLIProxyAPI and the same Codex harness. The tested account reached a Pro/Max requirement; a free web account does not establish OAuth inference eligibility. Label indirect Antigravity Claude models separately. |

## Observed results at capture time

- Grok OAuth, authenticated account model listing, Responses inference, and actual
  Codex harness arithmetic succeeded. Three Grok models passed single screenshot
  grounding checks; one timed out. This does not prove full computer use or the
  account's free-tier classification.
- A personal Google account passed Antigravity OAuth, returned seven chat models,
  and answered the arithmetic check through the OAuth Responses adapter using
  `gemini-3.8-flash-high` (HTTP 200). Actual Codex invocations also returned
  HTTP 200, but two screenshot checks missed the target button. Actual guest
  computer use remains unverified. A separate Berkeley Workspace attempt lacked project
  binding; do not generalize that result to all Workspace accounts.
- The tested Muse onboarding reached a subscription/payment requirement; no
  purchase or usable model token was completed. Other assigned accounts must be
  checked individually.
- Claude's loopback OAuth callback reached the real authorization page. The tested
  account requires Pro or Max, so no token, inference, or computer-use pass is
  claimed. An existing expired Claude connection failed refresh with invalid
  grant and was correctly classified as requiring sign-in. The provider is
  included in the Host setup row.
- The Host UI currently marks Antigravity unavailable because of the consumer
  third-party-use restriction. The successful technical probe did not enable it
  for shipping or establish a free-tier default.
- The isolated guest download completed, but the original memory heuristic
  blocked startup. At the requester's instruction, admission and automatic
  memory shutdown were removed. The next attempt hit the macOS VM-count limit;
  after a slot became available, the original guest booted and passed native
  enrollment and protected account copy. The original Chrome Gatekeeper failure
  was resolved by integrating the reviewed shared bootstrap from `a62d37dc0`.
  Chrome, the pinned Codex app, computer-tool resources, and audio prerequisites
  installed and verified in this original guest. Source runtime setup opened a
  real chat and desktop stream. Full agent inference exposed an incorrect
  ChatGPT route, then Grok rejected the todo tool's root union schema. Routing
  was corrected; the final schema compatibility projection remains unverified
  against the full tool set. A guest Keychain prompt blocked the next cold-start
  check. Live model-settings persistence and actual guest computer actions also
  remain unverified. The compact chat Models panel and local development Console
  frontend were updated after discovering that the earlier run used the published
  frontend; those paths still need behavioral acceptance. Preserve the original
  VM when retrying, and use Aglit Host for all visible guest interaction.

## Recheck provider guidance before account testing

- [Antigravity authentication](https://antigravity.google/docs/install) describes
  personal OAuth and enterprise/project setup.
- [Antigravity FAQ](https://www.antigravity.google/docs/faq/) currently prohibits
  consumer login use through third-party agents, including CLI wrappers. A
  technically successful proxy request does not remove this restriction.
- [CLIProxyAPI Antigravity guide](https://help.router-for.me/configuration/provider/antigravity)
  describes the library login path. Read the pinned release from the repository's
  OAuth release contract rather than downloading an unreviewed replacement.
- [Muse subscription guidance](https://dev.meta.ai/help/subscriptions/subscribe-to-muse-code)
  identifies the subscription credential as Muse Code only; ordinary Model API
  use has separate billing. Recheck current terms and the exact account flow.
- [xAI pricing](https://x.ai/pricing) describes plan-level usage; it does not prove
  the connected account's plan or remaining quota.
