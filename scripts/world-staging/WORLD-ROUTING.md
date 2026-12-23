# Aglitica routing

## Private Staging

Keep the existing Serve listener and release intact. Dev needs a separate guest and separate release. Never alias Dev to Staging. No Funnel.

The Staging ingress reserves world.staging.aglit.ai before the API pool for HTTP and WebSocket upgrades. Until configured, the handshake has no matching certificate and the HTTP handler refuses the name. Test with node --test packages/server/src/world-ingress.test.cjs. The test substitutes loopback HTTP for the outgoing TLS transport.

1. Before issuing a certificate, obtain approval for temporary TXT creation and cleanup at _acme-challenge.world.staging.aglit.ai on issue and renewal. Use the Console lego DNS-01 process with a separate certificate name and storage. Leave the existing Console SAN pair, keys and renewal job untouched. Check SAN, validity, ownership and private permissions. Repeat for _acme-challenge.world.dev.aglit.ai only after separate Dev capacity exists and approval covers it.
2. Next to the private version 4 ingress configuration, install owner-only world-staging.json with absolute certFile and keyFile paths and target set to the private Brian Serve DNS name without port. Keep this file off source control. Deploy through the registered Staging pipeline. Confirm the running ingress includes the module. Check certificate selection, page, health and frame policy through split DNS, and compare both Console roots, an authenticated chat and a live stream to the baseline.
3. Notify the game owner after HTTPS passes. Request a release using --origin https://world.staging.aglit.ai with both Staging frames. Test a real /ws join and a denied foreign Origin. The old preview accepts only its original Origin. Do not rewrite Origin to make a check pass. This preview strips cookies and identity headers and is unsuitable for authenticated play. Coordinate with sign-in owners before changing Serve.
4. On regression restore the previous ingress configuration and known-good ingress artifact through the same pipeline. Verify Console, chat, streams and the existing private game again. Do not revert the game.

## Public proposal only

No public changes are authorized. Keep private DNS overrides. Public DNS can point just the game at a separate connector without exposing the private Console. Enforce sign-in before any public exposure, with independent approval for Production. Never publish an anonymous preview.

| Public name | Dedicated named tunnel | Proxied CNAME target | More specific Worker route with no script |
| --- | --- | --- | --- |
| world.staging.aglit.ai | aglitica-staging | <staging-uuid>.cfargotunnel.com | world.staging.aglit.ai/* |
| world.dev.aglit.ai | aglitica-dev | <dev-uuid>.cfargotunnel.com | world.dev.aglit.ai/* |
| world.aglit.ai | aglitica-production | <production-uuid>.cfargotunnel.com | world.aglit.ai/* |

For each approved environment, run cloudflared outside the guest. Allow exactly its listed hostname to reach only a dedicated loopback game sign-in gateway with WebSocket support and original Host and Origin. End with http_status:404. No network routes, Console upstream, wildcard, game credentials or guest egress. Confirm WebSockets are enabled. Create the no-script exception ahead of public DNS to bypass the wildcard in packages/public-api/wrangler-subdomain-proxy.toml. Verify route precedence on every proxy deployment. Keep auth and game state uncached. Test sign-in, sign-out, forbidden origins and negative Console paths before opening access.

Expected incremental standard pricing per environment per month is USD 0 for a named tunnel, USD 0 for a proxied DNS record and USD 0 for an exclusion. No Workers requests, KV reads or metered Worker duration on this path, so USD 0 per connected player-hour for these items. Existing host, bandwidth constraints, protection services and optional subscriptions are separate. Extending the existing Worker would still need private origin connectivity and would meter HTTP requests and upgrades. Avoid that path.

Universal SSL normally covers world.aglit.ai but not the two deeper names. Verify existing edge certificate coverage first. If absent, budget approximately USD 10 per zone per month for Advanced Certificate Manager covering both, subject to current account quote. Private origin certificates do not fix public edge coverage. With a zero-cost requirement, leave those names private unless already covered. Check current plan and terms before approval.

Rollback each name independently. Deny new requests and close active game streams at its gateway, remove its public CNAME, stop and revoke its connector, remove the tunnel, then remove only its no-script exception after DNS expiry. Check wildcard fallback cannot resolve the game and retest private access. Remove only dedicated certificates and subscriptions approved for removal.
