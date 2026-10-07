# Google connector authorization recovery

Google Workspace connector recovery uses the executing device's browser context. It must not
force an employee-specific browser profile onto another employee's OAuth flow.

Gmail `send_email` with `autoSend`/`sendNow` resolves a token with `gmail.send` before sending.
If the connector lacks authorization or scope, it obtains a scoped OAuth URL from the local
OAuth service, opens that URL, and uses the requested account's managed Google credentials
through `p1_passwords`. Existing Google sessions can complete account selection and consent
without a saved password. Passwords and access tokens are never included in recovery metadata.
Additional verification remains a user action when the sign-in helper cannot complete it.

Recovery retries only token resolution before the Gmail mutation. It does not retry sending an
email. After authorization succeeds, Gmail sends once and opens the existing sent-mail search
proof surface. Missing account selection and unavailable OAuth services remain explicit failures.

```mermaid
sequenceDiagram
    participant Gmail as Gmail tool
    participant OAuth as Local OAuth service
    participant Browser
    participant Passwords as Managed credentials
    participant API as Gmail API
    Gmail->>OAuth: Resolve account token with gmail.send
    alt Authorization needed
        Gmail->>OAuth: Request scoped authorization URL
        Gmail->>Browser: Open OAuth in device browser context
        Gmail->>Passwords: Request Google account credentials
        Gmail->>Browser: Complete sign-in and consent
        Gmail->>OAuth: Resolve token again (bounded retries)
    end
    Gmail->>API: Send once with authorized token
    Gmail->>Browser: Open sent-mail proof search
```

Focused regression coverage lives in `google-workspace-oauth-recovery.unit.test.ts` and
`google-token-recovery.unit.test.ts` under `packages/default-workspace/src/tools/shared/`.
