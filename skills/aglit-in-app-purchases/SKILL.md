---
name: aglit-in-app-purchases
description: Implement or repair Aglit and Persona in-app purchases, subscription paywalls, store product metadata, restoration and App Review submissions. Use for billing-related Apple rejections and paid-access setup.
---

# In-app purchases

Resolve the affected app, bundle, platform and existing store products first. Read the live catalog and selected build before changing a submission. A saved product, uploaded binary, submitted product and approved release are different states.

P00000: Never use the user's personal name in a package name, bundle identifier, application ID or product name. Use the existing company identities: Aglit mobile `ai.aglit.mobile`, Mac Store `ai.aglit.desktop.store`, Personas `ai.aglit.<persona>` and Buddies `ai.aglit.avatar`. Verify the actual signed binary and Apple's registered bundle ID, not only source configuration. Historical personal-namespace archives are not release inputs. An existing Apple-issued signing-certificate name or authenticated account address is not an application identity; do not rename credentials or registered products to conceal a mismatch.

## Current free release

The October 29 release decision makes Mini Computers, Buddy and the five Personas free now. Preserve the paid implementations, product IDs, verified ownership and history. Bundled release flags disable purchase UI, catalog initialization and paid requirements: Mini Computer `packages/host-setup-shared/src/billing/release-policy.json` (`paidAccessEnabled`), Buddy `packages/core/release-policy.cjs` (`purchasesEnabled`), Personas `packages/base/src/release-access.json` (`inAppPurchasesEnabled`). These are reviewed source inputs, not environment/user/remote toggles. A later paid release requires an explicit product decision, accurate disclosures and new App Review; never activate dormant purchases after review through remote configuration.

Free Mini Computer personal use includes Anywhere Access; enterprise licensing and separate AI-provider charges still apply. Free eligibility must not fabricate store ownership or bypass authentication/device/workspace authorization. Existing subscriptions are not canceled by the flag: retain access to store subscription management and disclose this fact. For free builds, submit app-only reviews and skip only dormant purchase-specific admission/evidence; preserve signing, native function, privacy/terms and source-bound delivery checks. Verify actual free startup and usable features, no catalog/purchase calls or upsells, and saved free metadata in every localization. Old paid binaries and purchase screenshots do not prove the free release.

The paid-mode implementation guidance below applies only when the bundled policy is explicitly enabled in a future reviewed release.

## Source and product ownership

- Aglit iOS/Android: `packages/mobile-app/components/MobileSubscriptionGate.tsx` owns purchase/restore and server verification; `MobileSubscriptionPage.tsx` owns presentation. Shared copy is `packages/host-setup-shared/src/ui/subscription-copy.json`. Read [billing architecture and configured products](../../docs/mobile-store-billing.md) for current identity, trials and server boundaries.
- Aglit Mac Store: `SharedSubscriptionSettings.tsx`, Host's existing StoreKit bridge and the canonical account entitlement. Direct-download Mac must not expose an unavailable StoreKit purchase path. Preserve free personal app/local-computer use and the single cross-platform Aglit account entitlement for Pro Anywhere Access. Enterprise use requires a license; Mini Computer disclosures point to support@aglit.ai. Do not apply this personal-use model to Persona or Buddy products.
- Astra, Faith, Verso, Disco and Macho: canonical repository `/Users/allen/Projects/personas`, shared `packages/base/src/PersonaAccessGate.tsx` and `billing.ts`, per-app `release/subscription.json`. Read its `docs/paid-access.md`: US$4.99 permanent unlock OR an eligible one-week trial then US$1.99/month, free download. Products and verified ownership remain per app. Gizmo is excluded.

- Aglit Buddies: canonical repository `/Users/allen/Projects/avatar` (the active branch is currently `codex/avatar-poc`), app `6827839825`, bundle `ai.aglit.avatar`. `src/purchase.html`/`purchase.js` own its dedicated unpaid window; `src/purchases.cjs` and the signed StoreKit bridge own verified access. Products are `ai.aglit.avatar.monthly` (US$1.99/month, eligible seven-day store trial) and `ai.aglit.avatar.lifetime` (US$4.99 once). Preserve its original Brian build/signing custody and source-bound upload journal; read `docs/pipeline.md` and `docs/store-upload.md` in that repository before packaging or upload.

Do not hard-code a localized checkout price or invent trial eligibility. Store catalog and verified entitlement determine the offer. Never assert paid ownership from local flags, an unverified receipt, client-decoded JWS, pending payment or cancellation. Finish transactions only after the owning verification boundary accepts them. Keep existing immutable account binding and schema validation.

## Free access before purchase

For a future paid release, Mini Computer personal app/local-computer use stays free; Pro pays for Anywhere Access and enterprise use requires a license. Preserve existing earned trial expirations and verified paid/license access. Determine that release's offer explicitly; historical seven-day account grants and separate store introductory offers must not be advertised as current free-release requirements. Read [cross-store free-access guidance](references/free-access-policy.md) when changing duration, entitlement gates, onboarding or store offers. Source documentation does not establish native delivery.

## Purchase screen

Show the actual subscription title, duration, localized renewal price, eligible trial and subsequent charge, automatic renewal/cancellation conditions, Restore Purchases, subscription management, privacy policy and Terms of Use. Apple Standard EULA is `https://www.apple.com/legal/internet-services/itunes/dev/stdeula/`; supplemental AI-use terms do not replace it. Preserve the Persona terms gate before purchase/model/voice hooks.

Explain which features require payment before the purchase action. Mini Computer must not mount an app-wide subscription gate: personal use, local computers, provider setup and available account/help surfaces stay accessible; verify Pro at the actual Anywhere Access boundary. Provide an obvious Close/Back action even for an unpaid user. Dismiss to an existing non-paid surface or limited welcome screen with a way to reopen options, restore, read policies and access available support/account controls. Closing must not purchase, sign the user out unexpectedly or mount paid features. Keep the exit usable during store loading or errors. Show the dismissible unpaid surface before awaiting StoreKit catalog or network requests; paid features still require verified entitlement. Verify Android Back where applicable and Mac's actual containing Settings/window dismissal. Buying permanent access does not cancel an existing subscription; explain that before purchase.

An icon-only exit is appropriate: use the standard back symbol to return through a navigation hierarchy and the standard close symbol to dismiss a modal/settings dialog. Give it the matching accessible name, a usable hit area and keyboard support; do not require a long visible text label. Match the actual destination, following [Apple's toolbar navigation guidance](https://developer.apple.com/design/human-interface-guidelines/toolbars).

For purchase-flow design review, read the pinned [RevenueCat paywall-design skill](../revenuecat-paywall-design/SKILL.md) with its [Aglit scope and provenance](../revenuecat-paywall-design/UPSTREAM.md). Use general design and disallowed-practice guidance as secondary references; our custom StoreKit/expo-iap flows do not use its RevenueCat dashboard, CLI or SDK operations. Check claims against Apple's current [In-App Purchase guidance](https://developer.apple.com/design/human-interface-guidelines/apple-in-app-purchase), [subscription presentation guidance](https://developer.apple.com/app-store/subscriptions/#clearly-describing-subscriptions) and the actual rejection.

Review the full welcome → explicit View plans → purchase page → Back → same welcome journey. The requested welcome is a distinct product/account/help surface, not the same sales page with its price cards hidden. Do not follow dismissal/cancellation with another offer or automatically reopen checkout. Return Mac settings to the actual existing Host home with available local-computer functionality. This is the requested product design; do not describe one specific welcome layout as a universal Apple requirement or claim compliance from an exit control or source preview alone.

## Apple metadata and submission

Inspect every configured localization, not just the primary English listing. Include a functional Standard EULA link in each App Description unless an authorized custom EULA is actually configured, and a functional privacy URL in each applicable Privacy Policy field. Preserve other localized copy and reviewer access instructions.

Before replacing an existing review, confirm each exact product belongs to the app, has required localization, price/availability, and a real App Review screenshot showing its purchase screen with completed asset processing. Do not upload a web fixture or fabricated image as native purchase proof. Apple's first subscription must accompany the app binary **through the App Store Connect website**; do not attempt an API-only or app-version-only fallback. Only a positively verified previously approved subscription for that same app admits subsequent subscription API submission; an approved app binary, group or non-consumable alone is insufficient. Unknown approval history stops before canceling or replacing an existing review. When a first monthly subscription and permanent unlock are both required, include both products and their required versions with the binary in that website submission; this does not claim a separate API prohibition for every non-consumable. Include the exact required subscription, subscription-group and non-consumable **versions** in the same review submission, then read back its items and state. Read current Apple API documentation before changing its versioned relationship model.

Aglit's reusable admission/metadata helpers are `scripts/deploy/apple-subscription-review.cjs`; the mobile submission entry is `packages/mobile-app/scripts/deploy-ios.js`. Personas uses `scripts/release/apple-purchases.rb` with each app's journaled `release/apple_review.rb`. Preserve mutation journals, upload fences and configured release policy. Missing product metadata must stop replacement before cancellation; ambiguous writes require readback, not blind replay.

When a release entry imports an external helper, register that helper in the package Pipeline inputs so the frozen release source contains it. The mobile Pipeline must include `../../scripts/deploy/apple-subscription-review.cjs`; compilation in the full checkout does not prove the frozen runner received this admission guard.

For 2.1(b)/3.1.2(c)/5.6 rejections, record the exact rejected version/build and message. Correct both source and store metadata. Capture a screen recording of the corrected native build showing dismissal/reopening, purchase options, duration/price, restoration and policy links. Attach the recording to App Review Information and reference it in concise Notes; reply to the reviewer only when explicitly authorized. Do not claim a screenshot, recording or native purchase is verified before inspecting it.

## Acceptance and delivery

Use bounded source compilation and actual product checks under repository policy; do not introduce automated runners. Exercise unpaid launch → close → reopen without paid access, store error/loading, eligible/ineligible trial, cancellation/pending, verified purchase, restore/relaunch, wrong-account rejection, expiry/refund and permanent ownership surviving subscription expiry where applicable. Distinguish browser fixtures from native StoreKit/sandbox proof. Bind native evidence to the live executable path and build: Buddy's single-instance lock can redirect a launch of a corrected app to an older running preview. Preserve active work and verify the actual process before capturing proof.

Capture the complete purchase page and its destination at readable scale, including below-fold offers, restoration and legal links. Source previews must retain a visible preview label and remain excluded from App Review uploads. Inspect the actual image signature/MIME instead of assuming a `.png` filename contains PNG bytes. In screenshot galleries, load embedded images before capture and inspect each saved result for blank or truncated content; preserve the original captures.

Follow existing package Pipelines and authorization boundaries for builds, uploads and review/publication. This skill grants no permission to start a manual release, replace an unrelated queued submission, change pricing or make a real purchase. Report source changes, saved live metadata, product submission, uploaded/selected binary, native evidence and public availability separately. If native build/evidence or account access is unavailable, name the exact remaining gate; do not resubmit the same incomplete binary.

Observed failure, October 29, 2026: checking Host setup alone missed the mounted Desktop app shell automatically opening an expired-trial upgrade dialog on launch and every 15 minutes. Audit both entry and shell; expired-trial personal use must stay open without an automatic offer, while explicit Pro/Anywhere Access actions retain their purchase and verification boundaries.

Observed failure, October 28, 2026: Macho’s source listing already contained the paid-access/EULA paragraph while its live App Store description and Notes still said no purchase was required. Verify saved live fields after reload; repository text alone does not establish metadata delivery.

Observed failure, October 28, 2026: Aglit iOS 1.3.15618 (403) was rejected after its submission included only the app version. Its description lacked EULA/subscription disclosures and its unpaid gate had no exit; Persona's shared gate also hid Close until payment. Use this case to check the actual flow, not to infer the current status of every sibling app.

References: [Apple IAP submission](https://developer.apple.com/help/app-store-connect/manage-submissions-to-app-review/submit-an-in-app-purchase/), [IAP metadata](https://developer.apple.com/help/app-store-connect/reference/in-app-purchases-and-subscriptions/in-app-purchase-information/), [versioned subscription submission API](https://developer.apple.com/documentation/appstoreconnectapi/submitting-subscriptions-and-subscription-groups-for-app-review).

## Aglit docs

Before starting, skim [AGENTS.md](../../AGENTS.md) (map + hard rules) and the
[docs topic map](../../docs/README.md). Find this skill's topic in
[docs/INDEX.md](../../docs/INDEX.md) and check [memories](../../docs/agent-guidance/memories.md)
for known pitfalls. Add new durable findings to memories, not to AGENTS.md.
