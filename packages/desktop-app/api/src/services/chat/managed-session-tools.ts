/** Managed workspace code owns its tool roster; ordinary chats keep their pinned snapshot. */
export function resolveSessionToolSnapshot(
  agent: { id?: string; toolIds?: readonly string[]; managedSource?: unknown } | null | undefined,
  session: { toolIds?: unknown },
  alwaysEnabled: readonly string[]
): string[] {
  const source = agent?.managedSource as
    | { resourceId?: unknown }
    | undefined;
  const managed = Boolean(
    source?.resourceId && source.resourceId === agent?.id
  );
  if (!managed && Array.isArray(session.toolIds) && session.toolIds.length > 0) {
    return session.toolIds.filter((id): id is string => typeof id === 'string');
  }
  return [...new Set([...(agent?.toolIds ?? []), ...alwaysEnabled])];
}
