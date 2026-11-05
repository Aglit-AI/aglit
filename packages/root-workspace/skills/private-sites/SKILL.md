---
name: private-sites
description: Create and operate team-private websites on an Aglit employee device, using normal web servers and the existing Aglit SDK for authorized tasks and app or desktop streams.
---

# Build a private Aglit site

Use this workflow when a user wants an internal website, dashboard, game, or app
hosted by an Aglit employee. Keep the site, its data, and its serving process on
the employee's original registered device. A site is accessible only to current
members of its registered team after Aglit login.

1. Resolve the authorized employee, team, original device, and existing project.
   Reuse the owning task and source. For an existing game or app, inspect its
   actual launch requirements before deciding whether to serve web content or
   stream a native app. Do not move an employee or its account to another host.
   Discover the installed full tool catalog when a provider filter returns no
   schema; older filters can miss unified `p1_file` and `p1_terminal` IDs.
2. Build a normal website with an ordinary local server bound to loopback. Keep
   application files and durable data in the owning project's directory. Use
   supported runtime operations to start and stop only the site's own process;
   preserve existing user sessions and other sites. Keep its configured local
   destination fixed rather than accepting a visitor-supplied port or URL.
3. Site registration in v1 is private deployment data: prepare a reviewed entry in
   `packages/public-api/src/worker/sites-catalog.ts`'s server-only `PRIVATE_SITES` catalog
   with hostname slug `name`, human-readable `displayName`, a short `description`,
   original `deviceId`, and fixed loopback `port`. Shared contracts and public SDK
   examples must contain no actual device, employee, chat or window bindings.
   Before first launch, the original device's authorized owner must separately
   install its private `<userDataPath>/config/private-sites.json` matching
   `packages/types/schema/private-sites-runtime.schema.json` and the reviewed
   registration. Missing, unknown, duplicate or nonprivate configuration denies
   access; no request creates it. Keep original private hosting source outside
   public SDK/customer package contents. There is no runtime registration API.
   Prepare the catalog/configuration changes and focused evidence for the
   authorized release; editing source does not prove the private seed or make
   the site live. The backend derives the
   team and workspace from its trusted device registration. A hostname,
   workspace ID, claimed role, or caller-supplied identity never grants access.
   Do not expose a local server or tunnel as an alternative public URL.
4. Use the existing generated Aglit SDK client unchanged, with the site origin
   as its base URL and retain the generated `/remote-access/api`
   paths and query exactly: endpoint request proofs bind that original URL.
   Use the normal server for
   application endpoints. Keep device-wide SDK tokens and browser cookies out
   of frontend code. SDK calls retain the authenticated visitor's authorization,
   original task/session binding, tool audit records, and normal approvals.
   The site cookie admits the site perimeter only; it does not establish an
   authenticated encrypted device channel. Team membership permits site access;
   it does not grant unrestricted control of the device or another person's
   signed-in account.
   All website content and requests must reuse the existing web/mobile endpoint
   encryption, signing and device identity setup. The trusted browser wrapper
   uses `mountEncryptedSite` to decrypt HTML and assets only in the browser.
   Never add a gateway-decrypted proxy, plaintext fallback, or another crypto
   protocol. The original device alone decrypts requests to the local server;
   its existing channel writer seals responses and representation metadata.
   Share content deep links through `/_sites/bootstrap#path=<encoded-path>`;
   never put private app query data into a relay-visible bootstrap query string.
5. For native games or applications, use the SDK browser entry's
   `createDirectRemoteStreamTransport` with the existing authenticated,
   encrypted `runtimeFetch`, then mount its transport with `mountRemoteStream`
   (or the app/desktop convenience primitive). Bind the original device, agent,
   actual authorized persisted chat/session, stream ID, and exact enumerated
   app/window. The primitive does not launch applications or create a permissive
   session. Reuse existing generated WebRTC signaling and authorized input
   paths instead of introducing VNC, a public stream, or a second capture stack.
   Expose desktop capture only when the requested scope requires it. Keep view
   and input permissions explicit, and release only the owned viewer on
   disconnect. Simultaneous viewers of one native game share that game instance;
   do not claim independent player sessions without an implemented boundary.
   V1 app input supports complete key presses, clicks and left-button drags,
   without continuous holds or live held dragging. Desktop streams are view-only
   until verified logical display mapping exists. Check the actual game's input
   needs and report unsupported behavior instead of claiming full playability.
6. Verify the actual browser journey: a signed-out visit reaches the gateway login for
   the exact site URL returned by the runtime in its configured environment; a team member returns to the exact registered site and can
   use it; an authenticated nonmember is denied. Check protected assets, normal
   server routes, SDK actions, and any stream. Account logout or lost membership
   must stop access. Record actual play/input and decoded frames for a game;
   a healthy server or successful registration is not evidence of playability.

The gateway owns authentication callbacks and `/remote-access/api`. Do not replace it with
site JavaScript, add wildcard CORS, or store bearer credentials in URLs or browser
storage. Its site cookie must be host-only (`__Host-`, Secure, HttpOnly, Path=/,
no Domain), and login return destinations must be exact registered HTTPS hosts.
Sibling subdomains are same-site: mutating requests still need the gateway's
exact-origin/CSRF checks. Keep private responses out of shared caches.

Honor the current conversation's publication scope. For authorized hosting,
state the exact site/team/device and completed focused validation before making
it available. Report unavailable TLS, device access, runtime contracts, login,
or stream capabilities accurately; never substitute public hosting or broaden
team/account access to make the demo work.
