# Remote Client Cache Architecture

Remote web UI data is cached by authorization and routing scope. A route identifier is never an
authorization credential, and finding cached data never marks a runtime authenticated or ready.
The normal consolidated remote authorization boundary still runs whenever device or workspace
scope changes.

## Canonical scope

Scoped presentation resources use this identity:

```text
authEpoch / deviceId / workspaceId / resource / resource filters
```

- `authEpoch` is an in-memory, non-secret generation number. Login completion and logout advance
  it, making data from the previous account generation unreachable without putting an email,
  token, session id, or other credential in a cache key.
- `deviceId` and `workspaceId` partition data only after authentication. They remain routing
  context and do not grant access.
- Resource-specific filters belong in the key whenever they can change the response.

The current agent query keys follow this structure. Workspace-reference snapshots additionally key
on source mode and whether the caller requested all remote references. Task lists already key on
workspace, agent, and device.

## Resource ownership

| Resource             | Scope                                         | Cache owner                                  | Invalidation                                                   |
| -------------------- | --------------------------------------------- | -------------------------------------------- | -------------------------------------------------------------- |
| User device list     | User-global                                   | Remote bootstrap request cache               | 30-second TTL, explicit refresh, device deletion, login/logout |
| Agent list/detail    | Auth epoch + device + workspace               | TanStack Query                               | Mutation/SSE invalidation, query GC, auth-epoch rotation       |
| Workspace references | Auth epoch + device + workspace + source mode | Bounded in-memory snapshot map               | Explicit refresh, source/scope change, auth-epoch rotation     |
| Task lists           | Workspace + agent + device                    | TanStack Query and scoped persisted snapshot | Mutation/SSE invalidation and polling                          |
| Recent conversations | Device + workspace                            | Zustand plus scoped persisted snapshot       | Scope identity, force refresh, and SSE refresh                 |

The user-global device endpoint is shared across bootstrap and selector consumers. Concurrent reads
reuse one in-flight promise, and successful results have a short TTL. Explicit refresh bypasses the
TTL, while account transitions and device deletion clear it.

Workspace snapshot maps are bounded to avoid retaining an unlimited number of visited scopes.
TanStack Query continues to use its configured garbage-collection window.

## Scope transition

```text
select employee
      |
      v
clear active scoped auth/context ---- cached data does not make auth ready
      |
      v
push SPA route
      |
      +---- read only the matching authEpoch/device/workspace cache entry
      |
      v
authorize target runtime + fetch stale/missing resources
      |
      +---- success: publish target data and runtime readiness
      |
      +---- denied: metadata-free login/error boundary
```

Never use a fallback cache entry from another device, workspace, or auth epoch to fill an empty
target scope. In particular, global Zustand snapshots must not seed remote agent queries because
canonical agent ids such as `root-agent` can exist on many devices.

## Memoization guidance

Use memoization after the data boundary is correct. It is appropriate for expensive deterministic
derivations such as merging device options, building workspace models, sorting task lists, and
filtering selector trees. It does not deduplicate requests or isolate data between scopes.

Prefer narrow Zustand selectors for independent scalar fields. Use a shallow composite selector
only when a component consumes several related fields together and the selected object would
otherwise be recreated on every store update. Do not add `useMemo` around inexpensive primitives
or use memoization as an authentication or cache boundary.
