# System prompt actions

`p1_codex_computer` exposes `inspect_system_prompt` and
`respond_system_prompt` under its existing unrestricted browser, terminal and
desktop authorization. Browser-only execution cannot use these actions. Risk
metadata is not authorization. Neither action accepts credentials, coordinates,
window identifiers, scripts or an executable path.

Inspection reports `no_prompt`, an explicit unavailable reason, or a supported
prompt with a summary and an opaque UUID challenge. A challenge belongs to the
current agent/session, expires after 30 seconds, and is replaced by another
inspection from that session. Response accepts `challenge_id` and `response`
(`allow_once` or `deny`). The backend consumes the challenge before attempting
input. Failed native attempts cannot be replayed. Closing a session or disposing the
provider invalidates its challenges and cancels its native operation.

```mermaid
sequenceDiagram
    Agent->>Provider: inspect_system_prompt
    Provider->>Authorization: Validate current unrestricted profiles
    Provider->>Native OS: Observe trusted process and exact dialog
    Provider-->>Agent: Summary and expiring session challenge
    Agent->>Provider: respond_system_prompt(challenge_id, response)
    Provider->>Authorization: Recheck current permission
    Provider->>Provider: Consume challenge
    Provider->>Native OS: Revalidate original process/window/content, press once
    Native OS-->>Provider: Original window dismissed or explicit failure
    Provider-->>Agent: Result
```

The Mac implementation targets only Apple's system-volume SecurityAgent and its
English Keychain access dialog with exactly `Allow`, `Always Allow` and `Deny`.
`allow_once` invokes only `Allow`. Any editable field causes
`credential_required`; field contents are never read. Existing Accessibility
permission is required and is not changed by inspection.

The Windows implementation verifies the system `consent.exe` Microsoft
signature, original process creation time, interactive session and window. It
handles accessible English Yes/No UAC dialogs on the existing `Default` desktop
through UI Automation. It neither switches desktops nor changes UAC policy.
Secure desktop returns `secure_desktop_unavailable`; unavailable UI Automation
access, credentials, unknown layouts and ambiguous windows fail closed. This
does not provide secure-desktop support.

Each native operation is bounded by a 12-second subprocess deadline and a
bounded accessibility tree. Native process/window identity stays in backend
memory. Only the summary and opaque challenge are exposed. Successful dismissal
does not establish that the requesting application completed its operation;
exercise the affected original action separately.

Platform acceptance requires an actual supported prompt, both response choices,
stale/replayed challenge rejection, and the original affected operation afterward.
Syntax checks and a `no_prompt` result do not qualify prompt interaction.
