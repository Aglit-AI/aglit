/** Managed workspace code owns its tool roster; ordinary chats keep their pinned snapshot. */
export function resolveSessionToolSnapshot(
  agent: { id?: string; toolIds?: readonly string[]; managedSource?: unknown } | null | undefined,
  session: { workspaceId?: unknown; toolIds?: unknown },
  alwaysEnabled: readonly string[]
): string[] {
  const source = agent?.managedSource as
    | { workspaceId?: unknown; resourceId?: unknown }
    | undefined;
  const managed = Boolean(
    source?.workspaceId &&
    source.workspaceId === session.workspaceId &&
    source.resourceId === agent?.id
  );
  if (!managed && Array.isArray(session.toolIds) && session.toolIds.length > 0) {
    return session.toolIds.filter((id): id is string => typeof id === 'string');
  }
  return [...new Set([...(agent?.toolIds ?? []), ...alwaysEnabled])];
}
