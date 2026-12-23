# World ingress decision

Internal echo uses Tailscale Serve HTTPS 8443 on Brian to 127.0.0.1:58182.
Use the exact HTTPS origin from tailscale serve status on port 8443. Split DNS resolves
world.staging.aglit.ai but the certificate did not cover that hostname.
Private Sites require team sessions and do not transport this WebSocket.

## Sign-in cutover (coordinate with EFTO-1909)

Follow [game sign-in](../../docs/architecture/game-sign-in.md). Run
scripts/dev/world-login.mjs on the host at 127.0.0.1:58183. Only after
verification switch Serve 8443 to this listener. Handle /auth/start,
/auth/callback and /auth/logout there. Keep exchange, cookies and expiry
outside Linux. Proxy only approved game paths to the constant 58182.
Require exact Origin and current session before /ws, close on expiry or
logout. Rebuild request headers from an allowlist. Drop Authorization,
Cookie, Tailscale identity, forwarding and client identity headers. Inject
only validated X-World-Player-Id and X-World-Display-Name from host session.
Reject absolute targets, CONNECT, arbitrary upgrades and redirects to private
services. Filter response headers including Set-Cookie. The guest gets no
outbound transport. The 10-minute echo check precedes five-minute auth expiry.

## Approval proposal only

1. Extending aglit-subdomain-proxy and its PUBLIC_API service binding
   can gate an exact world.aglit.ai host before wildcard device routing.
   A binding reaches another Worker, not this private VM. It still needs a
   fixed WebSocket-capable origin. Do not route via a device API, Private
   Sites, registry lookup, generic forwarder or a new Durable Object.
2. Prefer one dedicated named Cloudflare Tunnel aglit-world with a restricted
   connector outside the guest. Its only rule matches world.aglit.ai and
   forwards HTTP and WS to the login proxy on 127.0.0.1:58183. End with
   http_status:404. No private routes, host shares, SSH or alternate backends.
   Create one proxied world CNAME to the assigned tunnel UUID.cfargotunnel.com
   and a more specific world.aglit.ai/* no-script route to exclude the
   wildcard Worker. Verify route precedence, WebSockets, rate limits and
   anonymous denial before opening. Keep the connector token outside Linux.

Allen must approve the tunnel, DNS, route exclusion and Production release
including login origin separately. Remove the public DNS and connector and
restore wildcard routing for rollback with Production approval.

[Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)
at paid overage rates, one uninterrupted socket per player-hour, 2 ms CPU
assumed total for a pass-through upgrade, costs $0.00000034 per hour
($0.30/M requests + $0.02/M CPU ms times two). Routed frames cost zero
requests even at 54,000/h. Twelve upgrades per hour cost $0.00000408.
Direct Tunnel with Worker excluded adds $0 Worker cost and assumes standard
free Tunnel, no paid add-ons. Both exclude assets, login, model, host and
bandwidth costs. Avoid per-frame JS, KV, DO and payload logs. Revalidate
pricing and session renewal before launch.
