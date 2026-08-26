# Universal employee chat and task surfaces

The hosted Tasks page and mini-chat dock are user-global presentation surfaces. They show work from every employee workspace the authenticated user can access while preserving the device and workspace that owns each item.

## Scope and authorization

- The authenticated device inventory remains the source of accessible employee scopes.
- Each task list request is sent through the existing remote-access proxy with an explicit `deviceId` and `workspaceId`.
- The proxy remains responsible for authorization. A client-provided identifier is routing context only and never grants access.
- A task or mini chat retains its originating `deviceId`, `workspaceId`, and `agentId`. Opening it navigates to that exact scope.
- Failed or offline employee scopes do not hide successful scopes. The Tasks page returns the available aggregate and retries through its normal live polling.

## Data flow

```mermaid
sequenceDiagram
  participant UI as Hosted Tasks page
  participant Inventory as Authorized device inventory
  participant Proxy as Remote-access proxy
  participant Runtime as Employee runtime

  UI->>Inventory: Read accessible devices and managed workspaces
  loop Each authorized employee workspace
    UI->>Proxy: List tasks with deviceId and workspaceId
    Proxy->>Proxy: Authenticate user and authorize scope
    Proxy->>Runtime: Forward p1_task list
    Runtime-->>Proxy: Scoped tasks
    Proxy-->>UI: Scoped tasks
  end
  UI->>UI: Merge tasks and retain routing metadata
  UI->>Proxy: Open chat in task owner scope
```

## Mini chats

The dock renders chats from all employee scopes. The currently expanded session is the only chat omitted from the dock. Per-employee retention limits remain in place so activity from one employee cannot evict another employee's dock state.
