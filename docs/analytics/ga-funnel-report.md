# GA4 Funnel Report

> Tool contract update — November 4, 2026: legacy tool calls and acceptance procedures below are historical where they conflict with [current runtime tools and chat continuity](../agent-guidance/current-runtime-tools.md). Use native commentary/final answers and current advertised controls; retired tools must not be invoked. Preserve recorded evidence without treating it as current operational guidance.

This report is designed to answer:
- Are users getting successful responses?
- Where do they drop before conversion?
- Are failures (provider/checkout/charge) correlated with conversion loss?

## Data sources

Primary funnel events:
- `chat_respond_to_user` with `success=1`
- `begin_checkout`
- `subscription_checkout_success`
- `purchase`

Failure indicators:
- `chat_respond_to_user` with `success=0`
- `provider_error`
- `subscription_checkout_cancelled`
- `subscription_charge_failed`

Additional context event:
- `subscription_funnel` with `stage` from desktop checkout UI

## Requirements

1. Register an event-scoped custom dimension in GA4 for response success:
- Parameter: `success`
- API name used by CLI: `customEvent:success`

2. Ensure the following env vars are available when running the CLI:
- `GA4_PROPERTY_ID`
- `GA4_SERVICE_ACCOUNT_KEY_PATH` or `GA4_SERVICE_ACCOUNT_JSON`

## Run the CLI report

```bash
pnpm run analytics:ga:funnel-report -- --property-id <GA4_PROPERTY_ID> --days 30
```

Optional:
- `--success-dimension customEvent:success`
- `--output .tmp/analytics/ga-funnel-report.json`

Output:
- Console summary with step conversion/drop-off.
- JSON report saved under `.tmp/analytics/`.

## Funnel interpretation

- `Respond To User Success -> Begin Checkout`: product-to-monetization transition.
- `Begin Checkout -> Checkout Success Page`: checkout completion UX.
- `Checkout Success Page -> Purchase`: payment settlement and webhook reliability.

Failure ratios are reported against `Respond To User Success` event volume so regressions are visible quickly.

## Recommended GA Exploration setup (UI)

Use **Explore -> Funnel exploration** with these steps:
1. `chat_respond_to_user` filtered to `success=1`
2. `begin_checkout`
3. `subscription_checkout_success`
4. `purchase`

Then create companion free-form reports for:
- `provider_error` trend by day
- `subscription_checkout_cancelled` trend by plan
- `subscription_charge_failed` trend by currency/provider
