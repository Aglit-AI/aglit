# Model tunnel verification identity

Cloudflare's authenticated `GET /accounts/{account_id}/cfd_tunnel/{tunnel_id}/configurations`
binds the account in the request URL. Its response `account_id` is optional in the
[provider contract](https://developers.cloudflare.com/api/resources/zero_trust/subresources/tunnels/subresources/cloudflared/subresources/configurations/methods/get/).
Production verification accepts an omitted account echo and rejects any present
value that disagrees with the fixed account. The returned tunnel ID, managed
configuration source, version, ingress and complete configuration digest remain
required and must remain identical across the read-only verification.

This correction does not settle an earlier failed verification or edit its frozen
source. A newer admitted source uses the corrected verifier through the normal
package workflow; the earlier source and verification history remain retained.
