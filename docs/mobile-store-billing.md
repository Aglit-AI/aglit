# Shared Aglit subscriptions

## Current release: free access

Store in-app purchases are disabled by the bundled `purchasesEnabled: false`
policy. iOS/Android exclude ExpoIap, Android strips the billing permission,
and Mac/Microsoft Store packages omit their native billing components and
registration metadata. Apple review plans attach no subscription products.
The dormant implementations and historical product IDs remain for verified
existing purchases; this source change does not cancel store subscriptions.
Web checkout remains enabled on web and the regular desktop app. Mobile and
Host containers hide Upgrade and the Account Billing section, including direct
billing navigation. Re-enabling store purchases requires restoring native
registration and completing a new reviewed release, not changing a remote flag.

The current Mini Computer release is free, including Anywhere Access. It requires no checkout or active trial. Existing enterprise licensing and explicit account/device/workspace authorization remain unchanged.

`packages/host-setup-shared/src/billing/release-policy.json` is the source-controlled release policy shared by clients and Public API. With `paidAccessEnabled: false`, authenticated account access reports `entitled: true` and `expiresAt: null`; store ownership and existing account-trial fields remain factual and unchanged. This policy does not grant access to another account, device or workspace: the consolidated authorization checks still run before the Anywhere Access billing check.

Free access does not depend on store verification or the expiry scheduler. Existing expiry alarms cancel themselves without changing tunnel/device state, account settings, enterprise licensing or purchase records. New Microsoft checkout tickets are unavailable; verification/restoration of an existing purchase remains strict and account-bound. Re-enabling paid access requires a reviewed bundled source change and release; no environment or remote switch changes this policy.

## Dormant paid-access configuration

The following configuration is retained for existing purchases and a future reviewed paid release. It is not an active purchase requirement in the current bundled free release.

Mini Computer desktop and mobile are free for personal use. Pro enables Anywhere Access; enterprise use requires a license (support@aglit.ai). Subscription state must not gate the entire app, provider setup or local-computer use. Existing verified authorization still protects every remote target and Anywhere Access operation.

New accounts receive a thirty-day account-funded Anywhere Access trial from immutable account creation, with no automatic subscription or charge. Existing accounts retain their granted expiry, including the previous seven-day policy and legacy thirty-day grants; protected operator overrides retain their existing semantics. This account trial is distinct from an eligible store introductory offer, which starts only after explicit checkout and may auto-renew. The store configuration described below is a recorded state, not changed by UI copy or account-trial source.

Anywhere Access uses `ai.aglit.anywhere.monthly` on iOS and Android. The US base price is $4.99 per month, localized by each store, with one calendar month free on Apple and 30 days free on Google Play for eligible new subscribers. The paywall reads the actual localized renewal price and trial eligibility from the store; source copy alone does not change store billing. Users enroll in the store subscription before the trial begins. The store determines trial eligibility and renews automatically unless the user cancels.

The first subscription and app binary must be submitted together through the App Store Connect website. Automated review admission requires positive prior subscription approval for this app and stops before replacing an existing review when approval is absent or unknown. Later subscription API submission retains its existing product/version checks. Mac build/upload remains upload-only (`submittedForReview: false`); its first subscription review is a manual website step. Native screenshots/evidence and exact joint-submission readback remain required.

## Trial duration and mobile sign-in copy

Confirmed by Allen on October 29, 2026: **new accounts receive 30 days**. This explicitly supersedes the new-account seven-day default from PR #2766. New accounts use `thirty-days-v2`; existing `seven-days-v1` accounts and legacy records retain their original durations. Do not describe the new-account offer as a one-week trial. The shared login disclosure lives in `packages/host-setup-shared/src/ui/subscription-copy.json`. Local mobile computer setup does not require Aglit login or an Anywhere Access subscription. Sign in to control other computers, and use **View Anywhere Access plans** to open the existing native purchase page.

The account trial starts at account creation. Any separately eligible store introductory offer is shown from the actual store catalog (currently one calendar month on Apple and 30 days on Google Play). Viewing plans starts no subscription or trial checkout.

## One subscription across platforms

A verified subscription belongs to the signed-in Aglit account, not a device or operating system. The canonical `GET /api/subscriptions/access` returns that one entitlement for Mac, Windows, Android and iOS; `/mobile` remains compatible with already released clients. Desktop and mobile consume the same status and existing device authorization still applies. The mobile billing coordinator refreshes this entitlement on launch, foreground and its existing interval without gating personal app use. Users explicitly open Pro plans; the existing remote boundary separately checks Anywhere Access entitlement. Sign in with the same Aglit account on every platform; matching emails, platform identities and claimed purchase fields never grant access.

Purchasing and renewal stay with the original store. An existing Apple or Google Play subscription does not require a separate Windows or Mac subscription. Cross-store simultaneous checkouts cannot be atomically cancelled by Aglit; users manage and cancel each store purchase in that store.

## Ownership and access

The existing USER_REGISTRY user object owns billing state. `mobileSubscriptions.apple` and `.google` contain the store, purchase identifier, product, expiry, active state and verification timestamp. `hasSubscription` is a server-maintained snapshot. Public profile updates accept only the existing name fields; neither profile requests nor a client receipt can set subscription state. Public subscription responses omit purchase identifiers and tokens.

Apple's Server API verifies transactions for the app bundle and product and the signed-in user's `appAccountToken`. Google Play's Developer API verifies product, state, expiry and `obfuscatedExternalAccountId`. Account identifiers derive from the immutable internal user ID. Server requests go directly to the fixed store API origins; client-supplied URLs and decoded client JWS are never trusted. Apple JWS is decoded only after fetching it directly from Apple's authenticated Server API over TLS.

Enterprise use requires an explicit license; membership, invitations, email domains and roles do not establish one. The current subscription response retains deprecated `teamExempt: false`, so do not restore an obsolete team-membership billing exemption. Existing device/workspace authorization and managed-fleet boundaries remain separate from personal Pro purchasing.

```mermaid
flowchart LR
  Mobile --> Store[App Store or Google Play]
  Store --> Verification[Server verifies purchase ownership]
  Verification --> User[Existing user object]
  User --> Entitlement[Verified Pro subscription or active account trial]
  Entitlement --> Remote[Existing remote authorization boundary]
  User --> Expiry[Per-user expiry alarm]
  Expiry --> Cleanup[Revoke user tunnels and retire owned connector]
```

`GET /api/subscriptions/access` resolves current eligibility on every platform. `POST /api/subscriptions/mobile/verify` accepts only `store` and `purchaseId`. Store state is refreshed at most once per minute, and expiry is enforced on every access check. Unavailable required store verification fails closed for Anywhere Access; it does not block free personal/local app use.

The native gate supports purchasing, restoring, managing the store subscription, foreground refresh and expiry. It shows trial copy only when the store reports an eligible trial offer, and shows the localized renewal price. A transaction is finished only after server verification succeeds. A pending purchase, cancellation or unverified transaction cannot unlock access.

## Tunnel expiry

MOBILE_SUBSCRIPTION_EXPIRY stores scheduling metadata, not the subscription record. Each account is scheduled at its verified store expiry, with hourly renewal/refund checks. An alarm re-verifies current entitlement before revoking an expired account. It disables user tunnel registration and the user's Anywhere Access toggle, then retires exact per-device Cloudflare named tunnels. The public-key device binding is preserved. Fleet/employee connectors from the managed team catalog are excluded.

The desktop checks eligibility before creating a personal tunnel and during its existing heartbeat. It stops and forgets its connector when eligibility is denied or cannot be verified. The public remote authorization boundary checks eligibility after resolving and authorizing the actual personal target, before dispatching the request. Pipeline catalog management retains its existing authorization.

Provider cleanup failures retain a five-minute retry alarm. Requests remain denied while cleanup retries. Apple uses its store-defined calendar-month expiry, which can differ from 30 days. Renewed verified subscriptions and unexpired account trials keep Anywhere Access.

## Configuration and release gates

Required Worker bindings and secrets:

- Existing USER_REGISTRY, EMAIL_TO_USER_ID, USER_TUNNELS, SUBDOMAIN_REGISTRY and TEAM_ACCESS_STATE.
- MOBILE_SUBSCRIPTION_EXPIRY, class `MobileSubscriptionExpiryState`, with the checked-in migration in both Worker configurations.
- APP_STORE_SERVER_ISSUER_ID, APP_STORE_SERVER_KEY_ID and APP_STORE_SERVER_PRIVATE_KEY. Verification starts in Production and retries Sandbox only when Apple returns transaction-not-found code 4040010, supporting TestFlight purchases. APP_STORE_SERVER_ENVIRONMENT=Sandbox selects Sandbox directly for isolated validation. Sign In with Apple keys are separate from store-server purchase keys.
- GOOGLE_PLAY_SERVICE_ACCOUNT_JSON, authorized for purchase verification for `ai.aglit.mobile`.
- Existing CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_TUNNEL_MANAGEMENT_API_TOKEN for exact owned-tunnel cleanup.

Store resources:

- App Store app `6754395814`, group `22505646`, subscription `6826048181`, product `ai.aglit.anywhere.monthly`. On October 24, 2026, App Store Connect saved the US monthly starting price at $4.99 with recalculated localized prices, and restored the one-month free introductory offer across 175 regions. The subscription remains Prepare for Submission; saved configuration is not subscription approval. Apple requires the first subscription to accompany a new app version and a real review screenshot.
- Google Play app `4974019664912457771`, package `ai.aglit.mobile`. On October 24, 2026, Google Play saved the active auto-renewing base plan `monthly` at $4.99 US per P1M with recalculated localized prices, reactivated new-customer offer `trial-30-days` with a single 30-day free phase, and deactivated `trial-14-days`. Play applies base-plan price edits to new subscribers; existing subscribers remain on a legacy price until explicitly migrated. Native store purchase verification on an authorized physical phone remains required.

Native projects use expo-iap. Update and review CocoaPods resolution for ExpoIap/openiap before archiving iOS: release tooling intentionally rejects an unreviewed Podfile.lock change. Android consumes the library's BILLING permission through manifest merging. Rebuild both native applications; a JavaScript-only release cannot add billing.

Before activation, validate a purchase/trial, restoration on the same app account, wrong-account rejection, user cancellation, renewal, expiration/refund, team acceptance/revocation, account switching and personal connector retirement on authorized physical devices and local development services. Automated test runners and simulators are prohibited by the repository instructions. Source/contract checks do not replace this product proof.

## Windows Store draft

On October 24, 2026, Partner Center saved subscription add-on `ai.aglit.host.monthly`, Store ID `9PK11WMNKCJX`, for Aglit `9NXF276M579P` under Individual publisher Aglit Labs. The saved properties are Monthly with a one-month free trial and the US base price is $4.99, converted to localized tiers. Acquisition is hidden from the public listing and available only from the parent app. This is a draft, not live billing or a verified Microsoft purchase. Microsoft blocks submission until the parent app is published and tax/payout information is complete.

Do not activate the draft or advertise Windows purchasing before the native Store purchase/restore bridge and Microsoft server verification bind the purchase to the same immutable Aglit user used above. Windows subscriptions must extend the existing account entitlement, not create a Windows-only paid flag. Microsoft Store in-app purchasing is unsupported in elevated applications; the billing UI must run at the normal user level while Hyper-V operations retain their approved native elevation boundary. Store purchase verification also requires an associated Entra service application. No Microsoft verification credential or access grant was created by this change.

Windows verification now has authenticated /windows/session and /windows/verify routes. The session returns only the short-lived purchase-key audience ticket and a hash derived from the authenticated immutable Aglit user. Publisher credentials and the onestore service verification token remain server-side. The server sends the exact Store key to Microsoft's fixed recurrences API, checks the publisher/account claims and configured product 9PK11WMNKCJX, and grants access only for Active/InDunning records before their actual expiry. The recurrence ID is claimed transactionally by one Aglit account in the existing expiry Durable Object namespace; another account cannot restore it. Keys renew through the fixed Microsoft renewal endpoint before expiry. Server-managed Microsoft proofs remain private in the existing per-user subscription record and never appear in status/profile responses.

The packaged Host includes a separate StoreBilling application with mediumIL runtime behavior and an asInvoker native execution manifest. Its fixed catalog/purchase/restore bridge uses StoreContext on its STA UI thread with an owned hidden HWND. Checkout results do not grant access: purchase/restore returns a Store identity key to the authenticated web UI for server verification. The native helper refuses elevated and unpackaged execution, exchanges bounded messages over a one-use nonce-bound local pipe, and closes on parent disconnection or the bounded deadline. Hyper-V keeps its existing elevation boundary. The shared desktop billing panel uses the existing refreshed-OAuth status proxy on native Desktop and the canonical account API on the hosted Host console; it removes obsolete Stripe receipt polling. Trial and localized price come from the real Store catalog. Mobile rechecks the shared account entitlement before starting checkout.

Required API secrets are MICROSOFT_STORE_TENANT_ID, MICROSOFT_STORE_CLIENT_ID and MICROSOFT_STORE_CLIENT_SECRET for a dedicated application associated with parent product 9NXF276M579P in Partner Center. Do not reuse Microsoft sign-in credentials, ship the service secret in a client, select client-provided store URLs, or treat decoded Store claims as proof without Microsoft processing the key. The current personal Microsoft login has no usable Entra directory; registration and credential provisioning remain blocked until an operator supplies an administered tenant. Neither Client ID slot is currently configured. No credential or access grant has been created.

Development checks for this checkpoint: the real native helper compiled with MSVC 14.44.35207 and Windows SDK 10.0.26100.0, completed its nonce-bound pipe handshake, and rejected unpackaged execution with 0x80073D54. The actual Hono subscription router compiled and returned private/no-store 401 responses for unauthenticated session, verification and access requests. Changed TypeScript/JavaScript/Python sources passed focused syntax checks; schema generation was byte-stable. The shared billing panel compiled in a bounded local development preview, but visual inspection was unavailable after the desktop restart because no browser surface was connected. No successful purchase, restore or cross-platform billing acceptance is claimed.

Release remains blocked on the administered directory and approved service association, tax/payout onboarding, Store acquisition, and real Store-installed purchase/trial, restore, wrong-account, renewal/refund and cross-platform acceptance. Native compilation and unpackaged-app denial are development checks, not verified billing. Parent 5.0.87 remains in certification with a manual publication hold. Do not release a billing-enabled package or enable purchase acquisition until these checks succeed.

## Mac App Store implementation and acceptance

The Mac Store package now shares mobile bundle `ai.aglit.mobile`, Apple team `JXF6MR68Q8`, App Store Connect record `6754395814`, and subscription product `ai.aglit.anywhere.monthly`. Mac and mobile packages remain separate; see [shared identity migration](apple-shared-identity.md) for signing and release gates. The direct-download app retains `ai.aglit.desktop`. Historical standalone Mac configuration follows; it is retained for existing-purchase verification, not new submissions. The configured US offer is $4.99 monthly with one calendar month free for eligible new subscribers. App Store Connect app `6826745396` contains group `22511758` and monthly product resource `6826746381`; the product ID remains `ai.aglit.desktop.monthly`. Official API readback confirmed one `ONE_MONTH` period, a US $4.99 price, and a `FREE_TRIAL` introductory offer lasting `ONE_MONTH` for one period. Availability is currently US only, using the regular up-front payment for each monthly period; no 12-month commitment plan was created. English group/product localizations are saved in version 1 drafts, with no review submission. The real store catalog supplies localized renewal price and introductory-offer eligibility; missing catalog data disables checkout.

The MAS preload exposes billing only when Electron supplies `process.mas === true`. The main-process handler additionally checks the actual first-party owner window and main frame, rejects unknown request fields, and loads the packaged native component. `mac-store-billing.swift` runs StoreKit 2 inside the real Electron main process, validates the current process against the fixed Apple signing chain, personal team, Mac Store bundle identity and sandbox entitlement, passes the server-derived account UUID to purchase, and returns only verified transactions for the exact product and account. A receipt or renderer result never grants access. Cancellation and pending approval remain unentitled; current entitlements can recover after approval or reinstall without silently calling `AppStore.sync`. Restore calls `AppStore.sync` only after the explicit Restore action. The shared UI requests transaction finishing after authenticated server verification succeeds. Native finishing accepts only a transaction already verified by StoreKit in this process; finishing does not authorize account access.

`POST /api/subscriptions/mac/verify` accepts only a numeric purchase identifier. The existing authenticated Apple Server API verification checks the exact Mac bundle, product, environment, configured App Store ID and immutable account token. It does not accept client JWS. The actual Mac App Store Connect record is `6826745396`; source deployment configuration supplies this as the non-secret `APP_STORE_MAC_APP_ID` for HTTP requests and expiry alarms. The verifier has no default: absence fails closed before contacting Apple. Existing Apple Server API credentials must cover that app. Mac proof is private in `mobileSubscriptions.appleMac`, so it cannot overwrite the existing iOS Apple proof. Both contribute to the same canonical account entitlement, including expiry and revocation checks.

A direct-download Mac install continues to read `/api/subscriptions/access` without exposing a Mac purchase bridge. An existing Apple mobile or Mac subscription on the same Aglit account supplies Anywhere Access. Manage subscription opens the fixed Apple account-subscriptions URL; new Apple checkout requires an eligible App Store app. This change does not restrict all local VM use.

Native integration: `packages/desktop-app/scripts/build-mac-store-billing.cjs` builds `aglit-storekit.node` and `libAglitStoreKit.dylib` using existing Node headers and Xcode tools. The MAS target must include both as signed resources in `store-billing-mac`, and mount `mountCustomerMacStoreBilling({window, assertOwner})` in its main process. The native build reports its fixed bundle and team as packaging metadata. Its native-only closed `context` action lets the MAS runtime reuse the same signing-identity check without querying StoreKit; the renderer billing contract does not expose that action. The guard supports Apple re-signing for store distribution and rejects ad-hoc signatures. A first sandbox install needs no preexisting receipt: StoreKit verifies transactions directly. The separate MAS runtime/packaging work owns sandbox entitlements, provisioning, bundling, signing, and that mount. The regular DMG target retains its existing behavior.

Local development acceptance: the actual Swift/N-API module compiled and ran in real Electron, refusing an unrelated Electron identity and unknown input. A separate official MAS Electron 43.4.1 fixture with the exact store bundle and immutable `process.mas` also rejected its unprovisioned ad-hoc identity through the real native context action, then exited normally without a StoreKit request. A genuine development-signed official MAS Electron process subsequently passed the real native context guard. Its real StoreKit catalog lookup returned `$4.99` and `trialAvailable: true` for the configured product, then the owned process exited without purchase, restore or VM operations. The actual authenticated Hono route and verifier denied unauthenticated, malformed, wrong-account, wrong-app and unconfigured requests. An explicitly simulated Apple API response exercised separate Mac/iOS persistence and revoked-access denial. The actual shared settings component rendered with explicit browser fixtures for eligible/ineligible trial copy, purchase → server verify → finish, and existing Apple subscription management in a direct-download context. A failed silent StoreKit lookup retains verified backend status, and explicit Restore can still proceed through native restore → server verification → finish. These fixtures do not prove an Apple purchase.

Current-team development and distribution provisioning are configured for the exact store bundle. The development certificate is a valid Keychain identity on original physical Allen, and its profile admits only original physical Allen and original Agle; private keys were not exported or moved. The distribution profile uses the existing personal-team distribution identity. The genuine signed MAS context and catalog have now launched successfully, and the backend route is published with canonical production verification; the public route rejects an unauthenticated purchase request. This does not prove purchase or restore. Release still requires a signed MAS Electron build containing the sandbox-compatible bundled VM engine and StoreKit component, authentic review assets, and remaining app listing metadata. Verify real sandbox acquisition, eligible/ineligible trial, cancellation, pending approval, restore/reinstall, wrong Aglit account, renewal/refund and shared DMG/mobile access before submission. App Store review and approval remain separate gates. The new Mac catalog and its draft metadata are configured; no purchase, build submission, review submission or publication was performed. Existing iOS/Android products and prices were preserved.

## Stripe retirement

Stripe checkout, upgrade, cancellation, receipts and webhook routes return 410 with store-billing guidance. The Stripe runtime service and dependency are removed. Existing `plan`, `subscriptionID` and Stripe expiration fields do not authorize Anywhere Access. Account deletion tells users to cancel their store subscriptions separately; deleting an Aglit account cannot cancel an Apple or Google subscription.

Source retirement does not cancel already-running Stripe subscriptions, close the Stripe account, remove payment links, or revoke external credentials. Inspect the merchant account and retire its existing recurring billing before activating this change, to prevent continued Stripe charges alongside store billing. Stripe is currently signed out on this source machine. Preserve historical billing records. Do not claim customer migration, deployment or store approval from this source change.

## Store API references

- [Apple Server API](https://developer.apple.com/documentation/appstoreserverapi) and [Apple's maintained server client](https://github.com/apple/app-store-server-library-node) define the current production/sandbox hosts and subscription-status response.
- [Google Play subscription state and account identifiers](https://developers.google.com/android-publisher/api-ref/rest/v3/purchases.subscriptionsv2).
- [Apple introductory offers](https://developer.apple.com/help/app-store-connect/manage-subscriptions/set-up-introductory-offers-for-auto-renewable-subscriptions).

## App Review purchase-screen completeness

The mobile gate's Close action returns to a limited welcome page with a way to
reopen subscription options, restore, switch accounts, manage billing and read
policies. It never mounts paid remote-access children without verified access.
Mac billing remains inside dismissible Settings. Both surfaces explain the
subscription requirement and link Apple's Standard EULA alongside Aglit terms
and privacy. Store prices and eligibility still determine checkout.

The iOS review submitter now resolves the configured subscription and group
versions before replacing a review, rejects incomplete product metadata, and
attaches all required versions to the app's review submission. It also preserves
every localized description while appending the required Standard EULA link.
`apple-subscription-review.cjs` supports both configured Apple app identities;
Mac review operators must include its product/group versions with the binary.
Neither source changes nor a ready-state check supply the actual native purchase
screenshot or requested screen recording. Capture those from the corrected build
and include the recording in App Review Information before resubmission. The
October 28 rejection was iOS 1.3.15618 (403), with only one app-version item.
# Native review evidence before PackageCD submission

The iOS PackageCD production stage may build and distribute an exact binary to
internal TestFlight before purchase-flow QA. It stops before review replacement,
metadata changes or submission unless the original runner has operator-reviewed
native evidence for that exact Apple build. Gates and upload checkpoints are
unchanged. A retry continues the saved upload; it must not compile or upload it
again merely because evidence is missing.

After installing and inspecting the actual new binary, retain the native
welcome → plans → back captures and a screen recording in the private directory
`~/.aglit-ai/release-artifacts/.app-review-evidence/<appId>/<Apple-build-id>/`.
The recording should also demonstrate reopening plans, loading/error exit,
restore and working legal links. Inspect the complete price, duration, renewal,
eligible-trial and access-requirement disclosures. Source previews do not qualify.
Show the actual captures to the user before resuming submission, and attach the
recording to App Review Information with the existing reviewer workflow.

Create `review.json` only after that inspection. Use canonical `JSON.stringify`
serialization plus one newline, mode 0600, with exactly `kind`, `version`,
`binding`, `capturedAt`, and `assets`. The kind is
`aglit-operator-reviewed-native-purchase-flow-v1`, version is 1, and `capturedAt`
is the actual capture time in Unix milliseconds. Binding fields, in order, are
`appId`, `bundleId`, `source`, `version`, `build`, `buildId`, `artifactSha256`,
`uploadedAt`; these come from the unchanged package receipt and Apple's exact
processed-build response. `uploadedAt` is Apple's uploadedDate in Unix milliseconds.
The four asset entries, in order, have roles `welcome`, `plans`, `back`,
`recording`, with exactly `role`, `name`, `size`, `sha256`, `mime`. Use original
PNG/JPEG screenshots and MP4/MOV recording basenames; preserve their full hashes.

The admission checks exact source, company identity, IPA digest, Apple build and
capture time, full held-file hashes, and actual media signatures. It cannot
determine UI correctness from those bytes: the operator must inspect the native
journey before authoring the receipt. Missing, stale or changed evidence holds
production while preserving the existing review and uploaded binary. Mac's
registered package command remains upload-only and does not submit App Review.
