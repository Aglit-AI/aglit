# Flow and provider references

These screenshots come from the actual local Host development surface on
2026-10-22, refreshed for the centered setup flow and account-gated models.
They show the accounts-only surface, not a deployed release or a completed guest
installation. Recheck the current source and rendered UI before treating any
status or model name as today's expectation.

## Name, then provider

The setup sequence separates the AI's name from its provider/model choice.
Full setup also includes native mini-computer preparation. Reference names such
as Lucas are editable sample content, not required account identities.

![Name your AI step](../assets/name-step.jpg)

The next step contains provider images with Enabled badges for usable detected
accounts, ordered first. OpenAI has a Recommended pill. The model dropdown appears
only for a connected account with available models. This capture uses a detected
Codex account; do not hardcode the displayed model into QA.

![Provider and model step with connected accounts](../assets/provider-step.jpg)

Choosing a supported provider without a usable connection starts OAuth. Its model
selector stays hidden until connection succeeds, and save/continue stays disabled.
Unsupported providers remain visible with an explanation and no model dropdown.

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

- Windows recheck, October 29, 2026: the pinned CLIProxyAPI 8.0.39 Windows x64
  helper launched with the shared OAuth adapter after adding Windows binary
  admission and native ACL checks. For the requester's explicitly selected
  account, Grok issued access and refresh tokens, returned an authenticated
  `grok-4.7` catalog, and answered a bounded Responses request with HTTP 200 and
  `42`. The browser displayed a manual completion code; this check delivered it
  to the original state/PKCE-bound loopback callback. Do not count that manual
  diagnostic delivery as installer UI, automatic callback or guest acceptance.
  Claude's Google and email login methods both stopped at "We couldn’t verify
  your browser" before token issuance. Muse's existing vendor device-login
  command reached the selected account's password prompt after Google login
  returned `google_oauth_auth`; no Muse token or billing result was observed.
  The controller's Computer Use policy blocked iCloud Passwords, so its saved
  credential was not accessed. These blockers do not establish a paid-tier
  failure, absent credentials on another device, or Windows installer readiness.

- Grok OAuth, authenticated account model listing, Responses inference, and actual
  Codex harness arithmetic succeeded. Three Grok models passed single screenshot
  grounding checks; one timed out. This does not prove full computer use or the
  account's free-tier classification.
- A later full-catalog Codex request reproduced the root-union rejection with
  the 30 real tool definitions nested inside a Responses namespace. Normalizing
  those nested function schemas resolved the HTTP 400. With that catalog loaded,
  `grok-4.7-build-fast` completed arithmetic through Codex (HTTP 200, 6.1 seconds),
  then called a harmless diagnostic MCP addition tool and returned its actual
  result `42` (two HTTP 200 requests, 8.7 seconds). This proves tool transport and
  result handling; it does not establish native computer-action acceptance.
- A personal Google account passed Antigravity OAuth, returned seven chat models,
  and answered the arithmetic check through the OAuth Responses adapter using
  `gemini-3.8-flash-high` (HTTP 200). Actual Codex invocations also returned
  HTTP 200, but two screenshot checks missed the target button. Actual guest
  computer use remains unverified. A separate Berkeley Workspace attempt lacked project
  binding; do not generalize that result to all Workspace accounts.
- Antigravity follow-up: `gemini-3.8-flash-high` completed a real Codex
  diagnostic tool round trip with the 30 Aglit tool schemas loaded (two HTTP
  200 requests, result `42`, 17.5 seconds). Screenshot bytes leaving Codex were
  identical to the original PNG. A pixel-coordinate request returned the Continue
  button near `[500, 296]` on a 1000 by 800 screenshot; a native normalized
  bounding-box request correctly returned `[274, 454, 320, 546]` in
  `[ymin, xmin, ymax, xmax]` order. Deterministic conversion yields a center
  near `[500, 238]`, inside the actual button. Plain pixel conversion guidance
  alone did not make the model reliably return pixels.
- A fresh main Host screenshot received a correct normalized Employee picker
  box `[68, 233, 125, 456]` through Codex. The operator converted that box to
  `[345, 77]` and applied it through CUA; the actual Host picker opened and was
  then restored. This validates that grounding and conversion on the visible
  Host surface, not autonomous guest computer-tool execution. No general
  computer-use pass or completed integration fix is claimed.
- Additional Antigravity model check: `claude-sonnet-4-6` returned the correct
  Continue center `[500, 237]` in original pixels (HTTP 200, 4.4 seconds), then
  passed an actual Codex MCP diagnostic addition call with the complete Aglit
  schema catalog loaded (two HTTP 200 responses, result `42`, 6.8 seconds).
  This is indirect Claude access through Antigravity, not direct Claude OAuth.
  A separate Gemini executable-coordinate diagnostic was inconclusive because
  its MCP calls were cancelled under the diagnostic approval policy; do not
  count it as a native computer failure or an accepted fix.
- The compact Host Models panel's save/reopen persistence was verified for
  Grok 4.7. The subsequent next-invocation check passed as recorded below;
  autonomous guest computer-action acceptance remains open. The requester accepted the current integration scope
  on October 22, 2026; this does not convert those open gates into passes.
  Native Keychain access was restored and temporary credential material cleared.
- Model discovery integration now intersects the helper's standard `GET
  /v1/models` response with its single protected account registry and supported
  chat modalities. Grok additionally intersects its authenticated upstream
  catalog. Model IDs are discovered through those APIs; qualified default
  preferences remain separate policy. CLIProxyAPI still bounds the models it
  can route, so this is not proof of every upstream model or plan entitlement.
- Final local checks: the new discovery path passed full-catalog Codex diagnostic
  tool round trips for Grok (9.9 seconds) and Antigravity Gemini (8.4 seconds).
  The actual compact Host Models panel refreshed its four Grok choices,
  preserved its valid selection, and saved Grok 4.7 Fast with visible success.
  A subsequent real Host chat recorded `chatModel: grok-4.7-build-fast`, completed
  through Codex, and displayed `42` after a history retry. The initial chat load
  briefly reported unavailable; do not claim that loading race was fixed.
  Focused model-proxy TypeScript checking passed. Full Agent Settings remained
  unavailable in this development guest; only the compact Models panel passed.
- Rechecked October 22, 2026: Google's published model table includes Gemini
  3.8 Flash on Free/Plus, while Gemini 4 Argon requires non-trial paid Pro,
  Ultra, or Enterprise. Argon was absent from this account's observed catalog.
  Catalog entries and one successful model do not rank every free model's
  computer-use quality. See [current model availability](https://antigravity.google/docs/models).
- Muse OAuth completed for the assigned Berkeley account and issued protected
  credentials. The authenticated Models API returned model IDs, but both Spark
  Standard and Contributor inference returned HTTP 402 `billing_not_configured`.
  Meta's account readiness response explicitly required payment. No plan was
  purchased; no Muse inference, harness, or computer-use pass is claimed.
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
  was corrected; the full-catalog namespace fix and diagnostic MCP round trip
  subsequently passed as described above. The guest Keychain prompt was resolved
  through Host using the original guest login and its on-screen keyboard. Actual guest computer actions still remain unverified; compact model-settings
  save/reopen persistence subsequently passed as described above. The compact chat Models panel and local development Console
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

Windows provider integration follow-up (2026-10-29): the task-owned native Host
rendered ChatGPT, Grok, Muse, Antigravity and Claude. The real ChatGPT catalog
remained available; selecting Antigravity removed its model selector. Muse stays
existing-account-only. Canonical Host development compilation and pinned Windows
resource provenance passed. Full installed-guest inference and installer launch
were not repeated; Claude and Muse live sign-in remain incomplete as above.
