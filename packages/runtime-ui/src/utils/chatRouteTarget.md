# Task links to original chats

The shared web/mobile chat route accepts a session ID, canonical task UUID, or full
workspace ticket label in the existing `deviceChatSession` route. Generate its path
with `buildRemoteBrowserRoutePath`, not a handbuilt API or employee route.

`buildTaskChatRouteLink(task)` returns a scoped task UUID link using the authenticated
task response's `chatTarget.deviceId` and `chatTarget.workspaceId`. It returns null
when the original binding is incomplete or belongs to another workspace. Render
`task.ticketId` as the full link label; never derive a ticket prefix or employee from
its number. Agents call `p1_task` with `action: "get"` and the canonical `taskId`:
the authorized result includes `chatLink` and an "Open original task chat" link.
Use that returned URL directly; null means the original binding is unavailable.
The same helper is exported from `@aglit-ai/types` for web/mobile and API use.
The authenticated current workspace owns public-ticket resolution. Links grant no
access: opening one still revalidates chat authorization.

Resolution reads the session first using `runtimeAPI.getChat` with explicit device
and workspace and authenticated owner resolution. Every route/binding read passes
`{ revalidateAuthorization: true }` as the sixth read policy argument, so permission
checks cannot join or replay a prior authorized request. Only HTTP 404 permits
task lookup. `p1_task get` uses authenticated device/workspace execution scope
and an exact identifier read shared by the route and Markdown interceptor. The client requires an exact
task UUID or complete ticket match and confirms that the backend's original
`chatTarget` is readable before replacing the route through `remoteRouteStore`.
Different workspace ticket prefixes remain distinct.

Missing, inaccessible, ambiguous, or unbound tasks render an unavailable state.
Resolution never runs a task, opens a project chat, or initializes a replacement
conversation. Scope/navigation changes discard delayed responses before mounting
the chat. Reloading the canonical session route preserves original history.

This change does not add an unscoped `/chats/:id` route to the generated browser
contract: the supported public convention is the existing scoped route
`/employees/:deviceId/chats/:identifier?workspaceId=:workspaceId`.

Markdown primary clicks resolve task UUIDs and complete ticket IDs before opening
the existing web/mobile chat dock. A `taskId` query is also accepted when its bound
session matches the path; conflicting selectors fail without opening a chat.
Modified clicks retain ordinary browser behavior. Account changes during lookup
discard the result, and every chat read revalidates authorization.

`p1_chat` session-targeted actions accept `task_id` (task UUID or full ticket ID),
or a task selector in `session_id` for compatibility. Task resolution uses durable
lifecycle state in the caller workspace and the stored chat owner. It rejects
conflicting session/agent selectors, foreign-device bindings, missing chats, and
`create_session_id`; it never starts a task or creates a replacement session.
Sending or queueing a message retains the ordinary dispatch and sender rules.