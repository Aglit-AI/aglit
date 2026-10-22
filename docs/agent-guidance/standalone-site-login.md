# Standalone site login returns

Pipeline and Teams use the existing console Google callback and validated session-sync handoff. Their server-rendered sign-in page sends the router-selected page URL for both Google and email login. The console preserves closed Pipeline page routes (including registered `/p/<device>/<pipeline>` pages) and Teams `/access`; legacy `/pipeline` and `/team` aliases resolve to each application's home page.

The current tab's saved destination takes precedence over the short-lived cross-origin navigation cookie. New journeys replace the old independent Pipeline/Teams flags with one validated destination hint, preserving the page through the console callback. This hint grants no access: the receiving session-sync route still validates the persisted session, source origin and CSRF, and each management page retains its authorization boundary.

The hosted console shell forwards the selected Google, Apple, Facebook or X provider when it hands an explicit login URL to the homepage. This avoids a second provider chooser after a standalone site's Google button. The existing validated return destination is preserved separately; arbitrary provider values are not forwarded.

Sites uses its separate host-only login cookie and challenge-bound site sessions. Email login resumes the exact central `/login?target=…&challenge=…&return_to=…` URL. If a console login carries a Sites destination, it navigates back to that central flow without submitting console credentials. The Sites gateway still validates the registered target, challenge, membership and relative return path before issuing or redeeming a one-time code. Sites destinations must never be rewritten as console workspace URLs.
