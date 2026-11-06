const URL_FALLBACK_BASE = 'http://aglit.local/';

export const appendSessionAssetAgentQuery = (path: string): string => {
  try {
    const isAbsolute = /^https?:\/\//i.test(path);
    const target = new URL(path, URL_FALLBACK_BASE);
    const match = target.pathname.match(
      /\/(?:remote-access\/(?:public|workspaces?|user)\/api\/)?session-assets\/([^/]+)\/[^/]+(?:\/|$)/i
    );
    if (!match?.[1] || match[1] === 'sessions' || target.searchParams.has('employeeId')) {
      return path;
    }

    let employeeId = match[1];
    try {
      employeeId = decodeURIComponent(employeeId);
    } catch {
      // Keep the path value when it is not valid percent-encoding.
    }
    if (!employeeId.trim()) {
      return path;
    }

    target.searchParams.set('employeeId', employeeId.trim());
    return isAbsolute ? target.toString() : `${target.pathname}${target.search}${target.hash}`;
  } catch {
    return path;
  }
};

export const shouldUseAuthenticatedSessionAssetFetch = (
  url: string,
  _workspaceScoped: boolean
): boolean => {
  // All session-asset proof media must use authenticated fetch. One-time URL
  // signatures expire across reload, which leaves image/video cards blank.
  return url.includes('/session-assets/');
};

/** Pin proof requests to their source device; never replace an explicit asset scope. */
export const appendSessionAssetDeviceScope = (
  value: string,
  scope: { deviceId?: string | null; employeeId?: string | null; }
): string => {
  if (!value.includes('/session-assets/')) return value;
  try {
    const target = new URL(value, URL_FALLBACK_BASE);
    const explicitDevice = target.searchParams.get('deviceId')?.trim();
    if (!explicitDevice && scope.deviceId?.trim()) {
      target.searchParams.set('deviceId', scope.deviceId.trim());
    }
    // Carry the saved owner on legacy references before encryption and signing.
    if (
      !target.searchParams.has('employeeId') && scope.employeeId?.trim() &&
      (!explicitDevice || explicitDevice === scope.deviceId?.trim()) &&
      /\/session-assets\/sessions\//.test(target.pathname)
    ) {
      target.searchParams.set('employeeId', scope.employeeId.trim());
    }
    target.searchParams.delete('workspaceId');
    return /^https?:\/\//i.test(value)
      ? target.toString()
      : target.pathname + target.search + target.hash;
  } catch {
    return value;
  }
};

export const scopeSessionAssetCacheKey = (
  key: string | undefined,
  url: string | undefined,
  scope: { deviceId?: string | null; }
): string | undefined => {
  if (!key || !url?.includes('/session-assets/')) return key;
  try {
    const target = new URL(appendSessionAssetDeviceScope(url, scope), URL_FALLBACK_BASE);
    return JSON.stringify([
      target.origin,
      target.searchParams.get('deviceId'),
      key,
    ]);
  } catch {
    return key;
  }
};

/** Resolve ownership from the asset's conversation, not the selected desktop. */
export const sessionAssetSourceScope = (
  value: string,
  fallback: { deviceId?: string | null; },
  readConversation: (sessionId: string) =>
    | {
        employeeId?: string | null;
        sessionContext?: { deviceId?: unknown; } | null;
      }
    | null
    | undefined,
  context?: { employeeId?: string | null; sessionId?: string | null; deviceId?: string | null; }
): { deviceId?: string | null; employeeId?: string | null; } => {
  try {
    const path = new URL(value, URL_FALLBACK_BASE).pathname;
    const match = path.match(/\/session-assets\/([^/]+)\/([^/]+)(?:\/|$)/);
    if (!match) return fallback;
    const owner = decodeURIComponent(match[1]);
    const sessionId = decodeURIComponent(match[2]);
    // A history row has an explicit source even before its conversation is hydrated.
    // Its IDs select the request destination; the destination still authorizes the read.
    if (
      context?.sessionId === sessionId && context.deviceId?.trim() &&
      context.employeeId?.trim() && (owner === 'sessions' || owner === context.employeeId.trim())
    ) {
      return { deviceId: context.deviceId.trim(), employeeId: context.employeeId.trim() };
    }
    const conversation = readConversation(sessionId) ?? (
      context?.sessionId === sessionId && context.employeeId?.trim()
        ? { employeeId: context.employeeId.trim(), sessionContext: { deviceId: fallback.deviceId } }
        : null
    );
    if (
      !conversation ||
      (owner !== 'sessions' && conversation.employeeId && conversation.employeeId !== owner)
    )
      return fallback;
    const device = conversation.sessionContext?.deviceId;
    if (typeof device !== 'string' || !device.trim()) return fallback;
    const employeeId = conversation.employeeId?.trim() || (
      context?.sessionId === sessionId ? context.employeeId?.trim() : undefined
    );
    return {
      deviceId: device.trim(),
      ...(employeeId ? { employeeId } : {}),
    };
  } catch {
    return fallback;
  }
};
