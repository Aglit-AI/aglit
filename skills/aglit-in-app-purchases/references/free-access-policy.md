# Free access before purchase

Reviewed against official policies on October 28, 2026. Recheck these sources when making store or release changes; this reference is not a store approval.

## Requested experience

The user's latest direction is to keep the existing Persona/Buddy model and ensure Mini Computer Mac and Windows use the existing 30-day Aglit account trial. Persona/Buddy keep their eligible seven-day store subscription trials, which require explicit store checkout, plus their existing permanent unlocks. A separate seven-day no-checkout companion evaluation was considered and withdrawn; it is not a current implementation request or a published offer change. Preserve permanent purchases, active subscriptions, accepted team exemptions and available local mini-computer functionality on Mac and Windows.

Before Mini Computer account-trial use begins, explain its duration, exactly what needs payment afterward, and that no charge occurs unless the user explicitly purchases. Show the actual expiry date or remaining allowance during free use. After expiry, present a dismissible purchase screen; keep account, support, restore, legal and available data-access controls reachable. Preserve user-created data and avoid interrupting an in-progress action destructively. Do not repeatedly reopen an offer after dismissal.

An app-funded evaluation is not an auto-renewing subscription trial. A store introductory offer begins with explicit checkout consent and can renew automatically. If an evaluation is followed by a separately eligible store trial, explain both periods accurately; do not silently change or suppress an existing offer to make the durations appear identical.

Keep the Mini Computer login/start disclosure brief, then let accounts with authoritative trial access continue into the app. Suitable copy for that existing model is:

- Mini Computers: “New accounts include 30 days free. Afterward, Anywhere Access requires a subscription at [localized price]/month.”
- Mini Computers: “Nothing is charged unless you choose to purchase.” During evaluation, show “[remaining days] left · Ends [date]” from the authoritative entitlement.

Do not advertise no-checkout companion evaluation while the shipped gate requires store enrollment. Resolve prices from the actual store; if unavailable, keep access/support usable and state that current prices are available in purchase options rather than guessing a local price. Mini Computer account duration normally starts at account creation; preserve existing authorized operator overrides. Existing accounts must see their actual remaining time, not a renewed 30-day promise on each install. Do not say the entire Mac app locks when only Anywhere Access expires.

## Official policy boundaries

| Store | Applicable guidance | Implementation consequence |
| --- | --- | --- |
| Apple | [Subscription presentation](https://developer.apple.com/app-store/subscriptions/#attracting-subscribers) describes freemium and metered access before purchase. [Guidelines 3.1.1 and 3.1.2](https://developer.apple.com/app-store/review/guidelines/#in-app-purchase) separately describe time-based non-subscription trials and subscription introductory offers. | Keep paid digital purchases in the existing StoreKit flow. Apple's zero-price non-consumable trial provision expressly concerns non-subscription apps; do not assume it universally admits the mixed monthly/lifetime companion model. Document the actual free-access mechanism for review. |
| Google Play | [Subscriptions policy](https://support.google.com/googleplay/android-developer/answer/9900533?hl=en) requires clear duration, pricing, renewal and cancellation information, localized terms, and a visible dismissal when free functionality exists. [Offer phases](https://support.google.com/googleplay/android-developer/answer/12154973?hl=en) are part of a purchased auto-renewing subscription. | Free app access must not silently start a Play subscription. Use existing Play Billing for paid enrollment and its reported offer eligibility; keep subscription management reachable. |
| Microsoft | [Store Policies 10.8.4 and 10.8.6](https://learn.microsoft.com/windows/apps/publish/store-policies) require truthful trial scope and advance notice of restrictions on user-created content. [Subscription add-on trials](https://learn.microsoft.com/windows/uwp/monetize/enable-subscription-add-ons-for-your-app) require explicit acquisition and then auto-convert. | Keep app-funded access separate from the add-on trial. The [MSIX app trial](https://learn.microsoft.com/windows/apps/publish/publish-your-app/msix/price-and-availability) is a distinct parent-app licensing mechanism; do not reprice the free parent or alter its product type just to obtain it. Preserve existing purchase and publication gates. |

## Entitlement and current implementation

- Mini Computers already have an authoritative 30-day Aglit account entitlement in `packages/public-api/src/worker/account-subscription-trial.ts`, derived from the immutable account record. It normally starts from account creation, not app installation; the existing protected operator KV override is an explicit exception and must be preserved. Check the actual production state separately; source presence does not prove release. Mobile's gate admits `status.entitled`, and local mini-computer use on Mac and Windows is not universally subscription-gated.
- Persona and Buddy currently admit verified store ownership or an active store subscription trial. They do not have a separate admitted, persistent developer-funded evaluation entitlement, and none is currently requested. Any future evaluation would require an authoritative entitlement rather than changed text or a local timestamp returning paid children.
- If separate companion evaluation is explicitly requested later, admit it through a trusted identity and authoritative expiry, separately from purchase ownership. Reject a reset through reinstall, device-clock changes or account switching. Store credentials, unverified client JWS and claimed device IDs are not identity proof. Preserve normal terms, model-provider and runtime authorization boundaries during evaluation.
- On Apple, assess verified AppTransaction identity and availability before choosing a new mechanism. On Android, Play licensing/recognition alone does not supply a stable app user identity; reuse a real account boundary or explicitly design an appropriate admitted identity first. Do not claim cross-reinstall enforcement from SecureStore or a generated installation UUID.
- Do not mark evaluation as a paid subscription, finish a nonexistent transaction, create a fake purchase, or add reviewer-only access/timing exceptions. Do not create new store trial products or change prices/offers merely from this guidance.

## Release evidence

Exercise fresh free access, relaunch/reinstall, clock changes, expiry, dismiss/reopen, purchase cancellation/pending, restore, permanent ownership, account changes and offline/verification failure. Verify meaningful behavior on each real platform before submission. Update every store localization and review notes to match the shipped model. Existing IAP screenshot, replacement-binary and joint-submission requirements remain necessary even when checkout occurs later.

Current state: preserve existing companion store trials and verify the existing Mini Computer account trial on Mac and Windows. A separate free-first companion evaluation is not requested now and has not been implemented or natively verified. The previous welcome/plan navigation source is merged; that does not establish a new evaluation entitlement or store approval.
