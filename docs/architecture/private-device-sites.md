# Private device-hosted sites
> Readable guide: [Private sites](../../.aglit/wiki/product/private-sites.md). This file remains the working note.


`sites.aglit.ai` is the sign-in and directory surface. A registered website uses
`<name>.<deviceId>.sites.aglit.ai`. All pages, application data, assets and SDK
requests require canonical Aglit authentication and current accepted membership
in the original device's team. There is no public-site mode.
The authenticated directory lists every registered site the user's teams can
access with its display name and description. Each entry links to the site's
`/_sites/auth/start` entry, which creates the browser-bound challenge before the
central `/login?target=...` handoff. An unauthenticated direct visit uses that
same login-and-return flow; destinations never accept arbitrary redirect URLs.

```mermaid
sequenceDiagram
  participant Browser
  participant Site as Exact site gateway
  participant Login as sites.aglit.ai
  participant State as Per-site consistent state
  participant Runtime as Original device
  Browser->>Site: Navigate without site session
  Site-->>Browser: Host-only browser challenge and central login redirect
  Browser->>Login: Existing Aglit email-code authentication
  Login->>Login: Revalidate canonical session and accepted team membership
  Login->>State: Issue hashed 60-second authorization code
  Login-->>Browser: Redirect to exact registered site callback
  Browser->>Site: Code and original host-only challenge
  Site->>State: Atomically consume code and create bound site session
  Site-->>Browser: __Host-aglit-site cookie and clean original URL
  Browser->>Site: Page, asset, data or SDK request
  Site->>Site: Revalidate canonical session, membership, exact scope and Origin
  Browser->>Runtime: Existing web/mobile endpoint identity verification through Site
  Browser->>Runtime: Encrypted and signed site or SDK request through Site
  Runtime-->>Browser: Authenticated encrypted HTML/assets/results through Site
  Runtime-->>Browser: Direct encrypted app/desktop media
```

## Registration and device ownership

The server-only registry is `packages/public-api/src/worker/sites-catalog.ts`:
`PRIVATE_SITES` contains reviewed `{name, displayName, description, deviceId, port}`
deployment entries. Shared types contain generic contracts and helpers only.
Team/workspace scope still derives from the authoritative device/team catalog,
never a visitor field. There is no dynamic registration API in v1.

The original device separately reads its private owner-installed
`<FileStorageManager.userDataPath>/config/private-sites.json`. Its closed contract
is `packages/types/schema/private-sites-runtime.schema.json`: exactly
`{kind:"aglit-private-sites-runtime-v1",version:1,deviceId,sites:[{name,port}]}`.
The file is at most 32 KiB with at most 32 unique DNS-label names and ports
1024–65535. Its device must equal the current original device. Unknown fields,
duplicate JSON keys/names, malformed, missing, linked or nonprivate files deny
access. No route creates or repairs it. The reader uses bounded same-fd reads,
identity rechecks, native Windows SID/DACL verification or Unix private ownership;
separate ACL checks do not claim a held ACL lock. Only the fixed loopback host is
admitted, after the existing encrypted viewer and key-bound assignment checks.

Before the updated runtime's first launch on Milly, its original authorized owner
must install this private configuration to match the reviewed server registration
and prove the existing authenticated site still works. A source change is not
evidence that the configuration was installed. Preserve the original site server
and task/window bindings. Private `examples/deliverance-site` hosting source stays
in the repository but is excluded from the public SDK and customer Desktop
packages; generic public SDK examples remain available.

The site server binds to loopback on its original device. Every site request uses
the existing web/mobile encrypted endpoint channel at
`POST /remote-access/api/private-sites/{site_name}/request`. The runtime requires
the admitted encrypted viewer, enrolled v2 signing identity, authenticated email,
original device and key-bound workspace before decrypting the closed envelope
and contacting the registered loopback port. The same endpoint response writer
seals all bytes and representation metadata. The gateway has no website plaintext
or channel keys. Bodies are bounded at 10 MiB request and 16 MiB response. Normal
site WebSockets and server-set app cookies are not transported in this version;
external redirects are denied on the device.

Devices stay on their original physical hosts. An offline device yields an
unavailable site; it does not cause reassignment or fallback to another device.

## Authentication and origins

The central login and each destination use separate host-only Secure, HttpOnly
cookies with the `__Host-` prefix and Path=/, without a Domain attribute. The
central origin wraps the existing Aglit email-code login; it does not propagate a
parent-domain cookie. Redirects are fixed to exact registered HTTPS origins.
One-time codes and browser challenge hashes are exchanged transactionally in
`SitesState`, separate from canonical account credentials. Site sessions expire
after eight hours and recheck the canonical session and live team policy on every
request. Registration changes invalidate existing bindings.

Only schema-owned login/bootstrap endpoints are public and metadata-free.
`GET /_sites/context` is authenticated and returns the registered site/device,
code-owned agent, user email and team without session credentials. Exact Origin is checked on all protected
requests that carry it and required for mutations/upgrades; SameSite alone is
insufficient for sibling origins. Platform cookies/headers do not reach site
servers, private responses are no-store, and upstream CORS grants are removed.
Worker execution precedes static asset serving for these protected origins.

## SDK and media

Use the generated SDK unchanged with the site origin as base URL. Canonical
`/remote-access/api/...` paths and queries stay verbatim because v2 request proofs
bind them. The gateway supplies only its verified human principal and exact
device/workspace routing context, then re-enters consolidated remote admission.
The existing device trust, key enrollment, encryption and any required 2FA remain
mandatory; the site cookie alone never creates a device channel or tool grant.

Website delivery uses a generic trusted shell at `/_sites/bootstrap`, its generic
bundle at `/_sites/bootstrap.js`, and `/_sites/worker.js`. All require site login
and live team membership. The persistent shell owns the existing browser channel;
the service worker routes its child document and assets through that channel and
returns only browser-decrypted responses. It does not introduce another crypto
protocol. Without the owning shell/channel it returns an error, never an ordinary
network-content fallback. No private content or keys are cached by the worker or
stored at the gateway. Central authentication and routing metadata remain control
plane data, as in the existing web/mobile setup; private website content, requests,
responses and media are encrypted between browser and original device.
The shell carries content paths/queries in its browser-only fragment, including
worker redirects, rather than sending them as bootstrap query parameters. Share
deep links in that form; a URL entered before worker control necessarily reaches
the gateway as initial routing metadata. Restored browser-history shells reload
to establish fresh endpoint credentials and child-client custody.

`@aglit-ai/sdk/browser` provides `createAuthenticatedSiteRuntimeFetch`,
`mountEncryptedSite`, `createDirectRemoteStreamTransport`,
`mountRemoteStream`, `mountAppStream` and `mountDesktopStream`. Media uses the active
direct ICE/TURN transport and the existing input protocol. The caller binds a
real persisted chat, exact source stream and app/window or display. Input is
explicit and defaults to disabled. Destroying the viewer cancels pending local
gestures and closes only its own viewer lease. Input uses complete key presses,
clicks and left-button drags; continuous holds and live held dragging are not
supported. Desktop streams are view-only until verified logical display mapping
is available. Native game viewers share one app
instance; independent simultaneous games are not provided.

Seb's installed game is the native LÖVE application
`/Users/admin/Downloads/deliverance.app` (`com.sebsong.deliverance`, “slurp's up!”)
on original Milly device `6ff440cb793a8849`. Hosting uses the separate Demo Team
task DEMO-576; the existing paused QA task DEMO-571 remains unchanged. A native
window capture verifies the game renders; that alone does not prove playback
through the new Sites origin.

## Generation and release checks

Run `node scripts/sync/sync-public-api-types.js` and
`node scripts/sync/sync-runtime-api.js` after schema changes. These are
contract generators, not builds or test runners.

Release requires the SitesState namespace/migration, a reviewed original-device
site registration and server, compatible gateway/runtime versions, and TLS for
every nested site hostname. `*.sites.aglit.ai` does not cover
`name.deviceId.sites.aglit.ai`. Deployment is distinct from local implementation.
Deploy and verify the proxy branch before adding Sites Custom Domains, so new
DNS never reaches the old generic device path during a four-Worker rollout.
Then the Public API Pipeline's normal Wrangler deployment can provision DNS and
exact hostname certificates through Workers Custom Domains for `sites.aglit.ai`
and the initial Deliverance host. The existing subdomain proxy forwards exact
Sites hosts through its required Public API Service Binding before generic
device lookup, logging or response rewriting; it preserves the original request
and response. A missing binding fails closed without DNS fallback. Each additional registered site
needs its exact Custom Domain entry; unknown hosts grant no access. Existing
CNAME conflicts must be reconciled without blindly deleting records.
Validate login, team member access, nonmember denial, assets, existing SDK
authorization and actual decoded media/input on the requested product surface
before claiming a native game is browser-playable.
