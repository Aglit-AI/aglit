# Upstream source and Aglit scope

Vendored from [RevenueCat/ai-toolkit](https://github.com/RevenueCat/ai-toolkit/tree/b87a47a63421fb0f03134bfb0e7918addc922313/revenuecat/skills/revenuecat-paywall-design), commit `b87a47a63421fb0f03134bfb0e7918addc922313`, on October 28, 2026. We added one section to the end of `SKILL.md`, "Aglit docs"; the text above it is unchanged. The upstream MIT license is retained in `LICENSE`; `upstream.json` records the source and the hashes of the original upstream files.

The upstream skill manages RevenueCat dashboard paywalls. Aglit currently uses its existing StoreKit/expo-iap and server-verification workflows. For those apps, use this skill's general design and disallowed-practice sections as secondary audit references, checking claims against current Apple documentation and the actual rejection. Dashboard operations, RevenueCat MCP/CLI commands, SDK integration, offerings and experiments are outside this installation's scope.

Installing this skill does not install RevenueCat software, configure an account, change prices, migrate billing, publish a paywall or authorize a review submission. Follow [Aglit's IAP skill](../aglit-in-app-purchases/SKILL.md) for our app identities, access boundaries, native verification and release custody.

Apple's [In-App Purchase guidance](https://developer.apple.com/design/human-interface-guidelines/apple-in-app-purchase), [subscription presentation guidance](https://developer.apple.com/app-store/subscriptions/#clearly-describing-subscriptions), current App Review Guidelines and the reviewer's specific rejection remain authoritative. A skill or source preview does not establish compliance. Verify the exact native welcome → plans → Back journey, actual StoreKit purchase/cancellation/restore behavior and live App Store submission items before claiming readiness.

To update, review and pin a new upstream commit, retain its license, verify the changed instructions and refresh `upstream.json`. Do not update this vendored reference implicitly during a release.
