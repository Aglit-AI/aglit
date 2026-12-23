# Aglitica access policy

Dev and Staging stay on tailnet Serve for their entire lifetime. Never enable
Funnel on either computer. No Cloudflare resources or shared ingress changes.
The current private Staging preview bypasses sign-in. Anyone with tailnet
access to that port can play. Keep the login experiment separate.

| Target | HTTPS | Gateway on loopback | Bridge on loopback |
|---|---:|---:|---:|
| dev | 8446 | 58284 | 58282 |
| staging | 8443 | 58184 | 58182 |
| production on a separate node | 8443 | 58384 | 58382 |

Only Production is eligible for public access. See [Miki's offline rehearsal](secure/PLAYTEST.md)
for the approved scope, installation prerequisites and restrictions on the
existing private listener. No public activation is authorized.
## Cutover checklist for the coordinator

1. Obtain Allen's explicit approval for the Production release and separate
   approval for system provisioning. Anonymous play is acceptable in principle.
   Clear every release blocker in secure/OPERATIONS.md first. No public switch
   is built into this package.
2. Compare complete JSON from both Tailscale status commands against the
   approved before state. Review all other ports, redirects, foreground
   services, paths and flags. Keep the current 8443 route intact until private
   migration is separately scheduled. At private migration the only allowed
   difference is the exact game proxy destination in the table. Dev adds its
   own listener. Retain the full reviewed post-migration private configuration
   as private.json. Run node operator/secure/state.mjs ENV DNS private.
3. Production starts private with one game HTTPS listener and a single /
   handler pointing at its gateway. Preserve the existing private 9443 mapping unchanged. After review, only the coordinating session
   may expose that Production listener. Before opening the gateway, run
   node operator/secure/state.mjs production DNS public private.json.
   Only the exact name:8443 AllowFunnel flag may change. Verify the real
   forwarded address and marker from an outside client before admitting game
   traffic. Keep the gateway disabled if either is unavailable or ambiguous.
   After explicit approval set only the Production guard job's final argument
   to public, reload that job, then remove disabled. All generated jobs start
   private. Check both status outputs again. Test all other ports from outside.
4. Emergency stop using the close command in secure/OPERATIONS.md. The
   coordinator then removes only the Production mapping's public flag,
   checks both full snapshots equal private.json and restores private guard
   mode. Never reset shared Serve. Dev and Staging refuse public mode and
   reject Funnel markers, missing or non-tailnet client addresses. Route
   drift invalidates the watchdog lease within 15 seconds.

Do not use the old raw bridge, a catch-all proxy, a login handler, a device
API, console or workspace as a public target. No chargeable service requested.
