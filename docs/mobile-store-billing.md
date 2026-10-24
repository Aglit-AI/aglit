# Shared Aglit subscriptions

Anywhere Access uses `ai.aglit.anywhere.monthly` on iOS and Android. The US base price is $4.99 per month, localized by each store, with one calendar month free on Apple and 30 days free on Google Play for eligible new subscribers. The paywall reads the actual localized renewal price and trial eligibility from the store; source copy alone does not change store billing. Users enroll in the store subscription before the trial begins. The store determines trial eligibility and renews automatically unless the user cancels.

## One subscription across platforms

A verified subscription belongs to the signed-in Aglit account, not a device or operating system. The canonical `GET /api/subscriptions/access` returns that one entitlement for Mac, Windows, Android and iOS; `/mobile` remains compatible with already released clients. Desktop and mobile consume the same status and existing device authorization still applies. The mobile gate checks this account entitlement on launch, foreground and its existing refresh interval, and skips the paywall when the account is entitled. Sign in with the same Aglit account on every platform; matching emails, platform identities and claimed purchase fields never grant access.

Purchasing and renewal stay with the original store. An existing Apple or Google Play subscription does not require a separate Windows or Mac subscription. Cross-store simultaneous checkouts cannot be atomically cancelled by Aglit; users manage and cancel each store purchase in that store.

## Ownership and access

The existing USER_REGISTRY user object owns billing state. `mobileSubscriptions.apple` and `.google` contain the store, purchase identifier, product, expiry, active state and verification timestamp. `hasSubscription` is a server-maintained snapshot. Public profile updates accept only the existing name fields; neither profile requests nor a client receipt can set subscription state. Public subscription responses omit purchase identifiers and tokens.

Apple's Server API verifies transactions for the app bundle and product and the signed-in user's `appAccountToken`. Google Play's Developer API verifies product, state, expiry and `obfuscatedExternalAccountId`. Account identifiers derive from the immutable internal user ID. Server requests go directly to the fixed store API origins; client-supplied URLs and decoded client JWS are never trusted. Apple JWS is decoded only after fetching it directly from Apple's authenticated Server API over TLS.

Accepted team membership is the subscription exemption. It is read from the same TEAM_ACCESS_STATE records used by Teams, including revocation and legacy-grant retirement. Pending invitations and user-supplied emails/roles grant no exemption. This exemption supplies billing eligibility only; existing device and workspace authorization remains required.

```mermaid
flowchart LR
  Mobile --> Store[App Store or Google Play]
  Store --> Verification[Server verifies purchase ownership]
  Verification --> User[Existing user object]
  Teams[Existing Teams membership records] --> Entitlement[Subscription or accepted team membership]
  User --> Entitlement
  Entitlement --> Remote[Existing remote authorization boundary]
  User --> Expiry[Per-user expiry alarm]
  Expiry --> Cleanup[Revoke user tunnels and retire owned connector]
```

`GET /api/subscriptions/access` resolves current eligibility on every platform. `POST /api/subscriptions/mobile/verify` accepts only `store` and `purchaseId`. Store state is refreshed at most once per minute, and expiry is enforced on every access check. Missing store or team verification fails closed. Team members retain their exemption during a store outage.

The native gate supports purchasing, restoring, managing the store subscription, foreground refresh and expiry. It shows trial copy only when the store reports an eligible trial offer, and shows the localized renewal price. A transaction is finished only after server verification succeeds. A pending purchase, cancellation or unverified transaction cannot unlock access.

## Tunnel expiry

MOBILE_SUBSCRIPTION_EXPIRY stores scheduling metadata, not the subscription record. Each account is scheduled at its verified store expiry, with hourly renewal/refund checks and hourly team-exemption checks. An alarm re-verifies renewal and team access before revoking an expired account. It disables user tunnel registration and the user's Anywhere Access toggle, then retires exact per-device Cloudflare named tunnels. The public-key device binding is preserved. Fleet/employee connectors from the managed team catalog are excluded.

The desktop checks eligibility before creating a personal tunnel and during its existing heartbeat. It stops and forgets its connector when eligibility is denied or cannot be verified. The public remote authorization boundary checks eligibility after resolving and authorizing the actual personal target, before dispatching the request. Pipeline catalog management retains its existing authorization.

Provider cleanup failures retain a five-minute retry alarm. Requests remain denied while cleanup retries. Apple uses its store-defined calendar-month expiry, which can differ from 30 days. Renewed subscriptions and accepted team members keep access.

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

The current source verifies Apple and Google Play purchases only. Windows/Mac recognize those account entitlements through the shared API; acquiring a Microsoft subscription and verifying its cross-platform access remains blocked on the native billing bridge, Store acquisition, service association and tax/payout onboarding. Validate those with the real Store-installed app before enabling purchases.

## Stripe retirement

Stripe checkout, upgrade, cancellation, receipts and webhook routes return 410 with store-billing guidance. The Stripe runtime service and dependency are removed. Existing `plan`, `subscriptionID` and Stripe expiration fields do not authorize Anywhere Access. Account deletion tells users to cancel their store subscriptions separately; deleting an Aglit account cannot cancel an Apple or Google subscription.

Source retirement does not cancel already-running Stripe subscriptions, close the Stripe account, remove payment links, or revoke external credentials. Inspect the merchant account and retire its existing recurring billing before activating this change, to prevent continued Stripe charges alongside store billing. Stripe is currently signed out on this source machine. Preserve historical billing records. Do not claim customer migration, deployment or store approval from this source change.

## Store API references

- [Apple Server API](https://developer.apple.com/documentation/appstoreserverapi) and [Apple's maintained server client](https://github.com/apple/app-store-server-library-node) define the current production/sandbox hosts and subscription-status response.
- [Google Play subscription state and account identifiers](https://developers.google.com/android-publisher/api-ref/rest/v3/purchases.subscriptionsv2).
- [Apple introductory offers](https://developer.apple.com/help/app-store-connect/manage-subscriptions/set-up-introductory-offers-for-auto-renewable-subscriptions).
