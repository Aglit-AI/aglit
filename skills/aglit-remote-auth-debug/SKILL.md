---
name: aglit-remote-auth-debug
description: Use when debugging Aglit remote web/mobile login, email-code auth, public API auth, remote session bootstrap, missing devices/workspaces, 401 floods, CORS/CSP auth failures, or auth restore issues.
---

# Aglit Remote Auth Debug

Use this skill when remote web or mobile fails to authenticate, repeatedly calls protected APIs while logged out, or loses remote session bootstrap.

## Invariants

- Local dev and prod must use the same application/auth/chat/stream code paths.
- Only configuration, hostnames, build mode, and transport endpoints may differ.
- Do not add auth hacks or environment-specific branches.
- Do not copy user OAuth credentials, Gmail profiles, browser profiles, cookies, refresh tokens, keychains, or reusable auth material to VMs.
- Vanity root pages may show subdomain email hint and company logo only. Workspaces/devices must come from authenticated API routes after login.
- Public API user-global calls stay on public API auth, not the device proxy.

## Debug Flow

1. Identify exact route: root vanity, scoped workspace, chat session, desktop, terminal, or mobile webview.
2. Check `/api/users/me` and `/api/users/me/devices` status only after login.
3. If unauthenticated, ensure the UI does not spam authenticated device/workspace fetches.
4. Complete normal email-code login with `allen@aglit.ai` when validating demo/canary.
5. Confirm remote auth response returns authenticated state and remote session bootstrap material.
6. Confirm local storage/session state contains the expected remote session identifiers after successful login.
7. Reload cold and verify the scoped route does not fall back to new-chat or loading forever.
8. On mobile, verify cookie-backed public auth includes real `Cookie: aglit_session_id=...` plus CSRF when calling public APIs from React Native.

## Evidence

- Browser console errors and request status codes.
- Remote auth request/response path and status.
- Whether the page mounted the route from the URL or rehydrated to another route.
- Whether protected API calls are retried after a 401 while unauthenticated.
- Screenshot of login dialog or authenticated workspace.

## Common Failures

- The Pipeline hostname terminates non-Pipeline routes after its router; forwarding private-origin email login or `/api/users/me` there cannot establish a session/profile. Use the existing canonical console email-code/user service with the same actual browser authentication, keep the separate consolidated Pipeline operator check, and distinguish a missing human session from native admission failure. A private reverse proxy may return the canonical login's host-scoped cookies; agents must never borrow or copy an existing person's session as a substitute.

- Public API auth missing but device signing/encryption keys restored.
- `x-aglit-public-chat-session` used as if it authenticates every public API route.
- Workspace/device selection inferred from stale local storage.
- Concrete chat route rehydrated back to new-chat by bootstrap/auth refresh.
- Vanity root deriving workspace/device before user auth.
- HMAC-only public sessions (`s1.` cookies) with no `session:{uuid}` KV record. Login JSON and `/me/session-transfer` must return the signed cookie value. `/remote-access/api/session/sync` rejecting an opaque UUID as `session_invalid` is this failure: hosted employee chats can still *view* while `tools/execute` 401s. Do not treat that as model-proxy or Google-password failure.

## Aglit docs

Before starting, skim [AGENTS.md](../../AGENTS.md) (map + hard rules) and the
[docs topic map](../../docs/README.md). Find this skill's topic in
[docs/INDEX.md](../../docs/INDEX.md) and check [memories](../../docs/agent-guidance/memories.md)
for known pitfalls. Add new durable findings to memories, not to AGENTS.md.
