# Private network and HMR

Use this setup guide for the enterprise self-hosted path, including development that spans devices or private proxies. Inspect installed tools and repository configuration before choosing settings. This guide does not authorize network enrollment or company policy changes.


For self-hosted Aglit, use the default outbound relay when each computer and phone can reach the company's HTTPS account server over the cloud network, VPC, or VPN. Only that server needs an HTTPS proxy and DNS name. For environments that explicitly use Tailscale device transport, the server advertises the tailnet and the Desktop app creates and verifies its private Serve route during Anywhere Access enrollment. See the Connect devices skill's connection guide for the custom DNS and TLS commands.

## Smallest useful topology

- One device: reuse loopback dev/watch services and the existing app/browser profile.
- Multiple devices: serve frontend/API from one authoritative source host over the existing private network, including the live-update transport.
- Platform runner: use existing source-sync or an explicit revision projection and a native dev client. Record its actual source/renderer binding. Desktop UI, mobile JavaScript, embedded WebView and backend can have different watchers.

Explain hosts, services, private URLs, source binding, listener lifetime and native rebuild limits before startup. Do not silently install a VPN, join a tailnet, enable subnet/exit-node routing, alter DNS/access policy or create a public tunnel. Use authorized routes or request the exact missing action.

## Company network or Tailscale

If your DNS provider can point a CNAME at a reachable server or load balancer hostname, use your existing VPN or VPC and configure trusted HTTPS. Use the Tailscale steps below when setting up DNS or private routing through your existing network is harder.

Inspect identity, reachability, current access rules and service ownership using installed tools/help. Prefer established private networking/proxies. Tailscale Serve can privately front a loopback service within a tailnet; inspect existing mappings before changes. Tailscale Funnel is public exposure and is outside this private setup. Retain app/device authorization.

Keep listeners on loopback behind the private proxy, or on the explicitly selected private interface required by the project. A broad public bind is not a default shortcut. Verify clients can reach the chosen origin; source-host loopback URLs are wrong in remote clients. Preserve other work's listeners/routes.

## Use an enterprise-owned private domain

Use this setup when a team wants stable HTTPS URLs for its project across authorized devices. For example, `dev.swarm.example.com` can serve the project's dev UI, API and HMR, while `staging.swarm.example.com` serves a built candidate. A company VPN with private DNS can use the same layout. Aglit's own Dev and Staging use restricted Tailscale DNS, an authoritative resolver and a private HTTPS gateway.

1. **Choose the names and owners.** Pick a dedicated subtree of a domain the company controls. Identify the authorized DNS, gateway, application and identity-provider owners, the source host and the client groups. Keep a single authoritative project checkout. Give Dev and Staging separate upstreams, credentials and state when both are needed.
2. **Keep routing private.** Use the existing tailnet or company VPN. For a split-tunnel Tailscale setup, reach the resolver and gateway over their tailnet addresses and leave ordinary internet traffic on its existing route. This setup needs no exit node. Use approved subnet routes only if a service is behind a subnet router. Limit DNS access to the intended clients on UDP/TCP 53 and gateway access on TCP 443 using the existing network policy.
3. **Set up split DNS.** Reuse the enterprise DNS service or run an authoritative resolver such as CoreDNS on a private address. Serve records for the chosen names pointing to the private gateway. If using Tailscale, add a restricted nameserver for the dedicated suffix in the Tailscale DNS settings, or use exact environment suffixes if only those should resolve privately. Keep the resolver private, disable recursion on a dedicated authoritative resolver, and keep private service addresses out of public DNS. [Tailscale DNS reference](https://tailscale.com/docs/reference/dns-in-tailscale)
4. **Terminate HTTPS on the private gateway.** Use a certificate covering every served hostname and trusted by the actual browser, mobile and native clients. Use the enterprise CA with its trust chain installed on those clients, or an approved public CA using DNS validation. A wildcard covers one label below its suffix. Bind HTTPS on the private interface or keep the gateway on loopback behind Tailscale Serve TCP passthrough (for example, `tailscale serve --tcp=443 tcp://127.0.0.1:8443` for a gateway listening on port 8443). Terminate custom-domain TLS at the gateway and proxy each hostname to its own loopback or private upstream. Keep Dev's WebSocket upgrades and forwarded host/protocol intact. Route Staging to its built app and API. [Tailscale Serve CLI](https://tailscale.com/docs/reference/tailscale-cli/serve)
5. **Configure the application origins.** Set the real HTTPS URLs in the framework and API configuration, including host/origin allowlists and the HMR WebSocket host when needed. Register each environment's exact sign-in callbacks and configure its cookie and passkey scope. Exercise sign-in and device enrollment on the new origin with the normal approval flow.
6. **Verify from real clients.** On each claimed client, use the system resolver and confirm the private answer, then open HTTPS with normal certificate validation and complete sign-in. Check an unrelated public hostname still resolves normally and confirm the private service is unreachable from an unauthorized client. For Dev, follow a reversible edit through to the visible client update. For Staging, confirm the served build revision and run the intended workflow.

### Select a company Aglit account server in Staging

When the company runs a compatible Aglit account server, use its verified HTTPS origin in the Staging profile's **Account Settings → Account server**, or use the staging CLI with a compatible native runtime. Sign out of the current account before switching servers.

```sh
aglit-staging account-server --server https://staging.swarm.example.com
aglit-staging account-server --auth-provider COMPANY_PROVIDER_ID
aglit-staging account-server --json
aglit-staging console
```

Replace the URL with the actual company account-server origin and use the provider ID from that server's configuration. Complete browser sign-in and the usual device enrollment and Anywhere Access authorization before opening Console. Staging selects its own profile and defaults to `https://staging.aglit.ai` until a company server is configured there. The saved selection applies to that profile, and `web` opens that origin after checking it matches the runtime API origin. A project preview URL belongs here only if it also serves the compatible Aglit account API.

## Verify live updates

Use installed Vite/Next/Metro/backend configuration, not settings pasted from another version. Proxies must carry live updates as well as page/API traffic. For Vite inspect its version's host/origin allowlist and WebSocket client-address options; allow the intended private hostname, not every host. A page loading with a failed update connection is not HMR acceptance.

Check watched paths, symlinks/projections, client cache/source binding, certificates, proxy upgrades, origin-scoped cookies and the receiving app. Observe an owned edit through rebuild and visible adoption; restore diagnostic edits without discarding other work. Native dependencies, entitlements and compiled code need the authorized update path. A mobile dev shell must actually receive its JavaScript/renderer source.

Exercise the feature after the edit on each claimed device, recording source/build, visible result and auth continuity in the PR. Timing/interaction claims need comparable recordings. If only one device was tested, say so. Preserve sessions/prompts; do not disable the user's private network or another task's runtime to test privacy.

## Primary references

- [Vite server configuration](https://vite.dev/config/server-options): installed-version host/origin and update-transport settings.
- [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve): privately front a local service in a tailnet.
- [Serve CLI](https://tailscale.com/docs/reference/tailscale-cli/serve): current syntax and mappings.

These explain tools, not this user's enrollment/permissions or a successful multi-device session.
