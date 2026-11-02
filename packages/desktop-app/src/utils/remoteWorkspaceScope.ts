type RemoteWorkspaceScopeInputs = {
  routeWorkspaceId?: string | null;
  remoteScopeWorkspaceId?: string | null;
  forcedReferenceId?: string | null;
};

export const resolveRemoteWorkspaceScopeId = (_inputs: RemoteWorkspaceScopeInputs): string | null =>
  null;
