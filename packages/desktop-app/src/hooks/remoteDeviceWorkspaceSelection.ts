/** Explicit navigation remains a target even when the device is unavailable; not an auth grant. */
export const hasExplicitRemoteDeviceRoute = (
  route: { matched?: boolean; deviceId?: string | null } | null | undefined
): boolean => Boolean(route?.matched && route.deviceId?.trim());

export const resolveRemoteDeviceSelectionAfterRefresh = (options: {
  routeDeviceId?: string | null;
  currentDeviceId?: string | null;
  preferredDeviceId?: string | null;
  devices: readonly { deviceId: string }[];
}): string | null => {
  const routeDeviceId = options.routeDeviceId?.trim();
  if (routeDeviceId) {
    return routeDeviceId;
  }
  for (const candidate of [options.currentDeviceId, options.preferredDeviceId]) {
    const deviceId = candidate?.trim();
    if (deviceId && options.devices.some(device => device.deviceId === deviceId)) {
      return deviceId;
    }
  }
  return options.devices[0]?.deviceId ?? options.currentDeviceId ?? null;
};

/** Route scope wins over cached header state; it supplies no authorization. */
export const resolveRemoteWorkspaceDeviceId = (options: {
  routeDeviceId?: string | null;
  headerDeviceId?: string | null;
  scopeDeviceId?: string | null;
}): string | null =>
  options.routeDeviceId?.trim() ||
  options.headerDeviceId?.trim() ||
  options.scopeDeviceId?.trim() ||
  null;

export const selectRemoteDeviceMetadataCandidates = <T extends { deviceId: string }>(
  devices: readonly T[],
  selectedDeviceId: string | null
): readonly T[] => {
  const normalizedDeviceId = selectedDeviceId?.trim() || '';
  if (!normalizedDeviceId) {
    return devices;
  }

  const selectedDevice = devices.find(device => device.deviceId.trim() === normalizedDeviceId);
  return selectedDevice ? [selectedDevice] : [];
};

export const resolveRemoteManagedWorkspaceReference = (
  device:
    | {
        managedWorkspaces?: readonly {
          workspaceId?: string | null;
          slug?: string | null;
        }[];
      }
    | null
    | undefined,
  preferredReferenceId: string | null
): string | null => {
  const managedWorkspaces = Array.isArray(device?.managedWorkspaces)
    ? device.managedWorkspaces
    : [];
  const preferred = preferredReferenceId?.trim().toLowerCase() || '';
  if (preferred) {
    const matchingWorkspace = managedWorkspaces.find(workspace => {
      const workspaceId = workspace.workspaceId?.trim().toLowerCase() || '';
      const slug = workspace.slug?.trim().toLowerCase() || '';
      return workspaceId === preferred || slug === preferred;
    });
    if (!matchingWorkspace) {
      return null;
    }
    return matchingWorkspace.workspaceId?.trim() || matchingWorkspace.slug?.trim() || null;
  }

  for (const workspace of managedWorkspaces) {
    const referenceId = workspace.workspaceId?.trim() || workspace.slug?.trim();
    if (referenceId) {
      return referenceId;
    }
  }
  return null;
};

export const resolveRemoteEmployeeSelectionView = (view: string): 'tasks' | 'new-chat' =>
  view === 'tasks' ? 'tasks' : 'new-chat';

/** A route's team is a request target, including employee URLs. Only auth can validate it. */
export const resolveRemoteWorkspaceAuthReference = (
  routeWorkspaceId: string | null | undefined,
  fallbackWorkspaceId: string | null | undefined,
  ignoreFallback: boolean
): string | null =>
  routeWorkspaceId?.trim() || (ignoreFallback ? null : fallbackWorkspaceId?.trim() || null);
