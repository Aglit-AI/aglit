# Scoped navigation authentication

The public authentication boundary checks scoped document requests before dispatching to a device tunnel, bootstrap, cached fallback, or app shell. Browser storage tokens do not authenticate document requests; the browser must send a valid session cookie or complete login and session sync.

Only unauthenticated GET HTML document requests receive an empty `302` with `Cache-Control: no-store`. The login destination and return path are origin-relative, and the return path preserves the requested device/workspace path and query. The login page validates the destination and syncs the session cookie before returning. API requests, non-document fetches, downstream errors, and scope denials keep their normal status and response. Device and workspace identifiers are not credentials.

## Device-switch credential ownership

Authentication is keyed by client instance, encryption storage scope, and device/workspace scope. Switching scope supersedes the old request. A late response cannot publish credentials or bootstrap state to the new device or clear its in-flight request. A storage write can finish only in the scope captured when it began.

## Staging check

Use the Chats employee selector to exercise device switching; the Tasks employee filter stays within the current device scope. Check that authenticated deep links and refreshes keep the route, and that login returns to the original route after a missing or expired cookie. Unauthenticated API requests should return `401` JSON, and authenticated requests outside the authorized scope should be denied. Do not expose cookie values in evidence.
