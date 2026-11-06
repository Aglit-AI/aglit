# Universal employee chat and task surfaces

The hosted Tasks page and mini-chat dock are user-global presentation surfaces. They show work from every employee workspace the authenticated user can access while preserving the device and workspace that owns each item.

## Scope and authorization

- The authenticated device inventory remains the source of accessible employee scopes.
- Each task list request is sent through the existing remote-access proxy with an explicit `deviceId` and `workspaceId`.
- The proxy remains responsible for authorization. A client-provided identifier is routing context only and never grants access.
- A task or mini chat retains its originating `deviceId`, `workspaceId`, and `employeeId`. Opening it navigates to that exact scope.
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

## Header employee selector

Opening the hosted employee dropdown shows the in-memory employee list immediately so the menu does not wait on the network. Each open also refreshes that list in the background and applies the result without blocking render. In-flight refreshes are coalesced so a prefetch and a click do not stack duplicate requests; a click during prefetch queues one follow-up refresh. While that refresh is in flight, the open menu keeps the last complete rows so a temporary shrink does not flicker. After the refresh settles, the menu replaces those cached rows with the fresh employee list even if it is smaller. The selector keeps the rendered employee rows mounted after the first load so later opens reuse the same list instead of rebuilding it on every click.

## Mini chats

The dock renders chats from all employee scopes. The currently expanded session is the only chat omitted from the dock. Per-employee retention limits remain in place so activity from one employee cannot evict another employee's dock state.

Mini-chat presentation uses the shared responsive thresholds in `constants/responsiveLayout.ts`. A floating chat requires a viewport wider than the 720px mobile-layout boundary and taller than the 560px short-viewport boundary. The dock, new-chat launch, task/recent-chat navigation, and compact remote-chat presentation all use the same `isFloatingChatViewport` predicate.

```mermaid
flowchart LR
  Viewport[Viewport dimensions] --> Predicate{Width > 720px and height > 560px?}
  Predicate -->|Yes| Dock[Keep the current page and open a floating mini chat]
  Predicate -->|No| Page[Use full-page chat navigation and hide the dock]
```
