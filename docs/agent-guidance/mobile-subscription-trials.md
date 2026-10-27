# Account subscription access

All platforms use `GET /api/subscriptions/access`. Access is allowed for 30 days
from canonical Aglit `User.createdAt`, or while a store-verified subscription is
active. Accepted team membership does not bypass billing. `hasSubscription`
means a verified store purchase; `trialActive` is separate. `expiresAt` is the
end of current access (the later of an active trial and active subscription).
Missing/invalid account creation dates do not grant a trial.

The existing store introductory offers remain independently controlled by the
store. Account trial access does not start a purchase or auto-renewing billing.
AI credits are not included.

## Operator trial dates

Use the provisioned Cloudflare KV operator credential, through the existing
deployer Keychain loader. No credential is printed or accepted as a CLI argument.
Public account/profile requests cannot write trial overrides.

```sh
node scripts/mobile/subscription-trial.cjs show --email qa@example.com
node scripts/mobile/subscription-trial.cjs set --email qa@example.com --started-at 2026-09-01T00:00:00Z --reason "Verify expired account trial"
node scripts/mobile/subscription-trial.cjs reset --email qa@example.com --reason "Restore canonical account trial"
```

`set` writes only `USER_REGISTRY[subscription-trial-start:v1:<internalUserId>]`.
It never rewrites the account, its real creation date, purchase ownership, or
store transactions. Each override records the reason and update time; the command
prints the before/after dates. `reset` deletes only that override. KV propagation
can take up to 60 seconds; then use **Check access again** or reopen the app.

Use a dedicated QA account. Moving its date past 30 days removes trial access;
without an active subscription the existing expiry policy can disable/retire its
personal remote tunnels. Managed employee tunnel protections remain in place.
Changing a date cannot override an active paid subscription or cancel billing.
To exercise purchase/restore, use the store's normal sandbox facilities.

Production delivery after an authorized merge is handled by the registered
package Pipelines. A merged change is not proof of Worker deployment or a
processed TestFlight build; verify those outcomes separately.
