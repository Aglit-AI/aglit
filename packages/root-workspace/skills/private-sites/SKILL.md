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
2. Build a normal website with an ordinary local server bound to loopback. Keep
   application files and durable data in the owning project's directory. Use
   supported runtime operations to start and stop only the site's own process;
   preserve existing user sessions and other sites. Keep its configured local
   destination fixed rather than accepting a visitor-supplied port or URL.
3. Register the site through the installed generated sites API. Inspect its
   current contract and pass only schema-defined fields. The backend binds the
   registered site to its team and original device; a hostname, workspace ID,
   claimed role, or caller-supplied identity never grants access. Do not expose
   a local server or tunnel as an alternative public URL.
4. Use the existing generated Aglit SDK client unchanged, with the site's
   same-origin `/_aglit` gateway as its base URL. Use the normal server for
   application endpoints. Keep device-wide SDK tokens and browser cookies out
   of frontend code. SDK calls retain the authenticated visitor's authorization,
   original task/session binding, tool audit records, and normal approvals.
   Team membership permits site access; it does not grant unrestricted control
   of the device or another person's signed-in account.
5. For native games or applications, inspect the installed SDK's app/desktop
   stream primitive and current realtime capabilities. Reuse the authenticated
   stream and input paths instead of introducing VNC, a public stream, or a
   second capture stack. Select the exact authorized app/window; expose desktop
   capture only when the requested scope requires it. Keep view and input
   permissions explicit, and release only the owned viewer on disconnect.
6. Verify the actual browser journey: a signed-out visit reaches login at
   `sites.aglit.ai`; a team member returns to the exact registered site and can
   use it; an authenticated nonmember is denied. Check protected assets, normal
   server routes, SDK actions, and any stream. Account logout or lost membership
   must stop access. Record actual play/input and decoded frames for a game;
   a healthy server or successful registration is not evidence of playability.

The gateway owns authentication callbacks and `/_aglit`. Do not replace it with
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
