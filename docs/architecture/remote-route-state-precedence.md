# Remote route state precedence

Remote-scoped web and mobile routes use one deterministic precedence order. Route identifiers are routing context only; authentication and authorization are decided before the application shell mounts.

```mermaid
flowchart TD
  R[Scoped route request] --> A{Consolidated auth middleware}
  A -->|401 or 403| U[Metadata-free auth or access surface]
  A -->|authenticated| C{Concrete chat session id?}
  C -->|yes| H[Preserve concrete chat shell and composer]
  H --> T{Transport or hydration state}
  T -->|recoverable| P[Keep shell mounted; reconnect or hydrate in place]
  T -->|terminal| E[Show status-specific recovery without a spinner]
  C -->|no| W{Workspace context resolved?}
  W -->|no| L[Workspace loading or recovery]
  W -->|yes| N[New-chat workspace shell]
```

## Rules

1. Consolidated authentication and authorization are always first. Scoped unauthenticated or unauthorized requests return metadata-free 401/403 surfaces and never mount the application shell.
2. After authentication, a concrete `/devices/:deviceId/workspaces/:workspaceId/chats/:sessionId` identity outranks workspace discovery, employee selection repair, recent-chat state, and transport hydration.
3. The concrete session id is never inferred from recents and is never rewritten to new-chat during bootstrap, refresh, auth restoration, reconnect, or retry.
4. Recoverable transport and hydration transitions keep the existing chat shell, composer draft, attachments, and focus mounted. Loading feedback is rendered inside that shell.
5. Terminal outcomes stop retry indicators and expose a status-specific recovery: sign in for 401, request/access recovery for 403, return to chats for missing device/workspace/session (404), and reconnect/retry for transient transport failures.
6. Web and mobile embeds use the same route and shell precedence. Platform code may supply auth material or presentation chrome, but cannot choose a different route identity.
