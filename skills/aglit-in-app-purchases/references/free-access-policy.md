# Free access before purchase

Product direction updated October 29, 2026; official policy references reviewed October 28, 2026. Recheck these sources when making store or release changes; this reference is not a store approval.

## Current free release

The October 29 release decision supersedes the earlier paid-access launch: Mini Computers, Buddy, Astra, Faith, Verso, Disco and Macho are free now. Retain their IAP implementations, product identifiers, verified ownership and history behind bundled source flags. Do not expose plans, initialize a store catalog, request checkout or require a subscription while those flags are disabled. These are source-controlled release inputs, with no remote, environment or user override. Any later paid release needs an explicit product decision, accurate disclosures and a new reviewed binary.

Mini Computer free personal use includes Anywhere Access. Enterprise use still needs a license (support@aglit.ai); connected AI-provider usage and billing remain separate. This enterprise distinction does not apply to Persona/Buddy. All eight Apple base-app price schedules were read back as zero in every current territory; changing source alone does not establish store pricing.

Existing subscriptions are not automatically canceled by free access. Keep store account management reachable and disclose this fact. Free eligibility must remain separate from store ownership: never fabricate a paid subscription, permanent purchase, transaction or receipt. Preserve authentication, device/workspace authorization, terms acceptance and model/provider readiness.

The concrete bundled flags and their owners are in the parent [IAP skill](../SKILL.md). Read the actual reviewed source and live deployed backend; a client flag alone cannot make Anywhere Access free if the serving backend still enforces expiry.

## Future paid offers

Historical account grants and store introductory offers are retained data, not a promise of the next paid release's duration. Determine any future offer explicitly from that release decision and the real store catalog. An app-funded evaluation does not renew automatically; a store introductory offer begins with explicit checkout consent and can auto-renew. Explain both separately if both apply, including the actual duration, subsequent price, cancellation conditions and trial eligibility.

Do not restart an account grant on reinstall or derive paid ownership from a local timestamp. Any future companion evaluation needs an admitted identity and authoritative expiry, separately from purchase ownership. Preserve earned grants and permanent purchases. Do not silently charge or remotely remove free-release functionality after review.

## Official policy boundaries

| Store | Applicable guidance | Implementation consequence |
| --- | --- | --- |
| Apple | [Subscription presentation](https://developer.apple.com/app-store/subscriptions/#attracting-subscribers) describes freemium and metered access before purchase. [Guidelines 3.1.1 and 3.1.2](https://developer.apple.com/app-store/review/guidelines/#in-app-purchase) separately describe time-based non-subscription trials and subscription introductory offers. | Keep paid digital purchases in the existing StoreKit flow. Apple's zero-price non-consumable trial provision expressly concerns non-subscription apps; do not assume it universally admits the mixed monthly/lifetime companion model. Document the actual free-access mechanism for review. |
| Google Play | [Subscriptions policy](https://support.google.com/googleplay/android-developer/answer/9900533?hl=en) requires clear duration, pricing, renewal and cancellation information, localized terms, and a visible dismissal when free functionality exists. [Offer phases](https://support.google.com/googleplay/android-developer/answer/12154973?hl=en) are part of a purchased auto-renewing subscription. | Free app access must not silently start a Play subscription. Use existing Play Billing for paid enrollment and its reported offer eligibility; keep subscription management reachable. |
| Microsoft | [Store Policies 10.8.4 and 10.8.6](https://learn.microsoft.com/windows/apps/publish/store-policies) require truthful trial scope and advance notice of restrictions on user-created content. [Subscription add-on trials](https://learn.microsoft.com/windows/uwp/monetize/enable-subscription-add-ons-for-your-app) require explicit acquisition and then auto-convert. | Keep app-funded access separate from the add-on trial. The [MSIX app trial](https://learn.microsoft.com/windows/apps/publish/publish-your-app/msix/price-and-availability) is a distinct parent-app licensing mechanism; do not reprice the free parent or alter its product type just to obtain it. Preserve existing purchase and publication gates. |

## Entitlement and release evidence

- Mini Computer uses the same bundled release policy in the client, native purchase IPC, server access response and expiry scheduler. Free eligibility does not set `hasSubscription`; verification, receipt ownership and device/workspace authorization remain intact. Preserve existing grant records and actual paid history.
- Persona and Buddy free providers skip the paid coordinators and store initialization. Companion access is separate from actual lifetime/subscription ownership. Preserve their existing terms and local data; future paid mode remains dormant source.
- For a free release, exercise actual native startup, usable features, settings/legal links and existing subscription management. Verify no paywall, catalog request or checkout, and match the actual signed binary/source to the uploaded build. Browser adapters are source proof only. Save truthful free descriptions and reviewer notes for every configured localization.
- Submit a genuine free build as an app-only review. Skip only dormant purchase-specific admission and evidence; retain signing, native functionality, source provenance, upload journals and actual review-state readback. Old paid screenshots or binaries do not qualify as free-release proof.
- If paid mode is explicitly enabled in a future reviewed release, the parent skill's full purchase/restore/trial/cancellation/expiry acceptance and product-plus-binary submission requirements apply again. Never use the free branch to evade review of an offered purchase.
