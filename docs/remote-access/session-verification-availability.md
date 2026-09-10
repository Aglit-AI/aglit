# Session verification availability

Remote session verification must distinguish an invalid session from an unavailable session store. `remote-access/session-validation.ts` asks `AuthorizationService.validateSession` to report store failures and maps them to a specific availability error. Both the standalone remote worker and the parent public worker return a metadata-free 503 with `Retry-After: 1` and `Cache-Control: no-store`.

The request remains denied: no device tunnel, scoped bootstrap, or application shell runs. The error does not clear cookies, redirect to login, or fall back to another authentication mechanism. Actually missing, expired, or revoked sessions retain the existing authentication failure behavior.

```mermaid
sequenceDiagram
  participant Browser
  participant Boundary as Consolidated remote auth boundary
  participant Store as Session store
  Browser->>Boundary: Scoped request with existing session
  Boundary->>Store: Validate session
  alt Store unavailable
    Store--xBoundary: Verification failure
    Boundary-->>Browser: 503, Retry-After, no scoped metadata
  else Session invalid
    Store-->>Boundary: No valid session
    Boundary-->>Browser: Existing authentication denial
  else Session valid
    Store-->>Boundary: Validated identity
    Boundary->>Boundary: Check workspace/device authorization
  end
```

Focused runtime-route tests cover scoped navigation, auth bootstrap, and agent requests during session-store failure, asserting no tunnel request, cookie clearing, or login redirect. The production logout report remains unconfirmed: the inspected production chat was signed in while its device proxy reported repeated 502 responses. This fix addresses a demonstrated failure-classification gap; it is not proof of the original production incident's cause. No production deployment was authorized.
