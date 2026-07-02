type RemoteWorkspaceScopeInputs = {
  routeWorkspaceId?: string | null;
  remoteScopeWorkspaceId?: string | null;
  forcedReferenceId?: string | null;
};

const normalizeWorkspaceId = (value: string | null | undefined): string | null => {
  const normalized = value?.trim();
  return normalized && normalized.length > 0 ? normalized : null;
};

export const resolveRemoteWorkspaceScopeId = ({
  routeWorkspaceId,
  remoteScopeWorkspaceId,
  forcedReferenceId,
}: RemoteWorkspaceScopeInputs): string | null =>
  normalizeWorkspaceId(routeWorkspaceId) ??
  normalizeWorkspaceId(remoteScopeWorkspaceId) ??
  normalizeWorkspaceId(forcedReferenceId);
