# Email relay policy

Outbound email has two authorized origins:

1. An inbound email created the agent session. The persisted Gmail thread target authorizes a reply on that same thread.
2. The user explicitly enabled **Email notifications** before a remote chat session was created. The session stores that opt-in and may create a synthetic notification target for the authenticated user's email.

An authenticated email address is identity metadata, not consent to email. Remote sessions without the explicit opt-in are deny-by-default, including sessions with legacy persisted synthetic (`session:`) relay targets. Missing or unreadable preference state is treated as disabled.

```mermaid
flowchart TD
  R[Agent response] --> T{Inbound email thread target?}
  T -->|Yes| E[Reply on the same email thread]
  T -->|No| P{Email notifications explicitly enabled?}
  P -->|Yes| N[Send notification email to authenticated user]
  P -->|No or unknown| S[Do not send email]
```

The user-global preference is defined in the public OpenAPI notification-preferences contract. Its default is `false`; the remote chat session copies an affirmative value into session metadata so the desktop email relay can enforce the decision without inferring consent from route or identity fields.
