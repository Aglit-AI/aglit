# Unified OpenOrange deployment

Status: topology validation and preview implemented; deployment execution is not implemented or qualified. This is the replacement contract for the interim profile/engine/client/pool setup, not a claim that Staging has moved to OpenOrange.

## Operator contract

One secret-free JSON manifest describes a deployment:

```json
{
  "version": 1,
  "origin": "https://staging.aglit.ai",
  "hosts": ["milly.<tailnet>.ts.net", "mike.<tailnet>.ts.net"],
  "storage": "milly.<tailnet>.ts.net"
}
```

`hosts` is the desired API capacity, not an automatically trusted device roster. Each entry is a Tailscale DNS hostname or an HTTPS DNS origin. The CLI normalizes them, rejects duplicates and insecure origins, and requires the storage owner to be listed. A single-host manifest can omit `storage`. Multi-host manifests require it explicitly: list order must never select a different database owner. The storage owner also anchors the initial managed proxy; this does not provide storage-host or proxy-host failover.

The manifest contains no Rivet token, namespace, installation key path, runtime selection, per-client config, upstream slot, health-policy switch or encryption option. Security is mandatory. Aglit owns the private generated files, credential lifecycle, original-device bindings and release receipts behind the adapter. Do not turn this topology file into a secret store.

`aglit server validate --config FILE` and `aglit server deploy --config FILE` currently return a topology preview with `applySupported: false`. `deploy --apply` rejects execution. A manifest cannot fall through to starting an unrelated server on the invoking computer. Existing legacy profiles remain separate compatibility inputs.

## Execution boundary to implement

1. Resolve each endpoint through existing authorized enrollment/control channels, verify the original device and installed capability, and perform resource admission. A hostname or reachable HTTP endpoint does not authorize provisioning. Never silently trust a new SSH key, copy employee private keys, or manufacture account membership.
2. Use the same source-qualified OpenOrange application artifact on local and cloud hosts. The platform adapter handles installation and process supervision. Portability of the runtime is separate from automatic infrastructure creation. Qualify each cloud adapter and runtime platform; do not advertise arbitrary cloud provisioning based only on topology parsing. No new Cloudflare resource is authorized by this design.
3. Bind the retained deployment identity and storage owner before generating credentials. Generate and provision scoped engine credentials only through authenticated protected channels; retain private credentials and common server identity internally. Refuse incompatible or stale clients and an unverified legacy data import. Do not add user-facing certificate, authentication or encryption bypasses.
4. Retain the proxy independently of API slots. Generate its private pool from admitted manifest hosts; do not expose a second upstream file to the operator. Existing devices' unrelated Serve routes and services remain owned by those devices.
5. Prepare a new slot without displacing healthy old capacity. Verify source, shared dataset, installation identity and real authenticated application readiness before adding it to the proxy. Drain old finite requests, permit streams to reconnect, then retire the old slot. Never replay interrupted mutations. Failed readiness leaves old capacity selected; fail closed when no healthy alternate exists.
6. Adding a host uses the same admission path. Removing one stops new admission and drains it before retirement. Changing or removing the storage owner requires a separate verified data migration, not an implicit side effect of editing the host list.
7. Persist source-bound leases, acknowledgements and rollback receipts on original devices using the existing Pipeline ownership model. The operator manifest does not replace custody or native release approvals.

## Managed engine launcher checkpoint

`packages/cli/src/server-engine.cjs` is an internal Unix engine launcher. It generates and retains an owner-only 256-bit engine credential, binds guard/peer/metrics listeners only to loopback, uses a minimal child environment, refuses disabled TLS verification, and requires exclusive ownership of the original private state directory. It does not expose a token or bind-address option to operators. The caller still owns authenticated HTTPS gateway provisioning, supervision, client credential distribution and traffic admission; the launcher is not yet wired to `server deploy --apply`.

A real Rivet Engine 3.1.1 on original Milly was exercised against isolated task-owned data on November 20. Credential and state modes were 0600 and 0700; unauthenticated access returned 401; concurrent ownership was rejected without disturbing the first engine; credentials survived restart; both stops removed only their owned lock. The HTTPS gateway was not configured or qualified in that check. Live Staging was not changed. This proves engine credential creation and lifecycle, not application end-to-end encryption, final data migration or deployment completion.

`packages/cli/src/server-engine-tls.cjs` adds the internal TLS transport. It obtains a certificate from the original running Tailscale device, retains its key only in an exclusive owner-only directory, validates hostname and validity, and accepts TLS 1.3 on a loopback listener. The original engine continues to enforce bearer authentication; the transport neither injects an administrator credential nor retries requests. It closes its sockets when stopped or when the engine exits. Certificate paths and TLS policy remain internal adapter inputs, not manifest fields.

On November 21, an isolated real engine on original Milly accepted authenticated HTTPS (200) and denied an unauthenticated request (401). The client verified the issued certificate through its normal CA trust; wrong-host verification and TLS 1.2 negotiation failed. Certificate and key modes were 0600, and temporary certificate outputs were removed after shutdown. This check exercised loopback TLS with the original device's DNS name; it did not publish a tailnet route, qualify cross-device HTTPS access, provision a cloud certificate, or wire the manifest executor. Existing Staging and Serve routes were preserved.

A subsequent isolated run published the TLS listener through a foreground Tailscale Serve TCP route. The original installed launcher needed its normal execution environment on macOS. The route rejected duplicate admission and passed traffic directly from Mike to Milly: verified TLS 1.3 returned 401 without the engine credential and 200 with it. Shutdown restored Milly's original Serve configuration and removed the engine lock and temporary certificate files. This qualifies the private route lifecycle and engine authentication on these hosts; the manifest still needs to own client provisioning, certificate renewal, service supervision, and cutover.

## Current acceptance gaps

The existing Staging deployer now checks authenticated HTTPS access to the configured OpenOrange namespace from each provisioned client before preparing or installing the release. It repeats the check before each client install. The check does not follow redirects or emit the engine credential. The readiness probe passed from Mike to the isolated engine on Milly and rejected an invalid credential. This check does not replace application readiness or provision a client from the deployment manifest.

The original two-device qualification proved OpenOrange reads/writes, unauthorized rejection and persistence through a client restart over authenticated SSH forwards. It did not qualify this manifest's executor, the final HTTPS engine endpoint, live ingress switching, full Aglit application journeys or the final Staging dataset migration.

Staging on Milly switched to OpenOrange at revision `5f2b3996dd2171f33253709a7902b6f23b930ea0`. Dev on Agle also uses OpenOrange and retains its original store for recovery.

Engine transport encryption, application end-to-end encryption, and disk/backup encryption are different boundaries. Trace and verify the protected application data and server-readable metadata before making security claims. A topology preview does not prove those boundaries.
