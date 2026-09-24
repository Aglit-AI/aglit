const URL_FALLBACK_BASE = 'http://aglit.local/';

export const appendSessionAssetAgentQuery = (path: string): string => {
  try {
    const isAbsolute = /^https?:\/\//i.test(path);
    const target = new URL(path, URL_FALLBACK_BASE);
    const match = target.pathname.match(
      /\/(?:remote-access\/(?:public|workspaces?|user)\/api\/)?session-assets\/([^/]+)\/[^/]+(?:\/|$)/i
    );
    if (!match?.[1] || match[1] === 'sessions' || target.searchParams.has('agentId')) {
      return path;
    }

    let agentId = match[1];
    try {
      agentId = decodeURIComponent(agentId);
    } catch {
      // Keep the path value when it is not valid percent-encoding.
    }
    if (!agentId.trim()) {
      return path;
    }

    target.searchParams.set('agentId', agentId.trim());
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
  scope: { deviceId?: string | null; workspaceId?: string | null }
): string => {
  if (!value.includes('/session-assets/')) return value;
  try {
    const target = new URL(value, URL_FALLBACK_BASE);
    const explicitDevice = target.searchParams.get('deviceId')?.trim();
    if (!explicitDevice && scope.deviceId?.trim()) {
      target.searchParams.set('deviceId', scope.deviceId.trim());
    }
    if (
      (!explicitDevice || explicitDevice === scope.deviceId) &&
      !target.searchParams.has('workspaceId') &&
      scope.workspaceId?.trim()
    ) {
      target.searchParams.set('workspaceId', scope.workspaceId.trim());
    }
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
  scope: { deviceId?: string | null; workspaceId?: string | null }
): string | undefined => {
  if (!key || !url?.includes('/session-assets/')) return key;
  try {
    const target = new URL(appendSessionAssetDeviceScope(url, scope), URL_FALLBACK_BASE);
    return JSON.stringify([
      target.origin,
      target.searchParams.get('deviceId'),
      target.searchParams.get('workspaceId'),
      key,
    ]);
  } catch {
    return key;
  }
};

/** Resolve ownership from the asset's conversation, not the selected desktop. */
export const sessionAssetSourceScope = (
  value: string,
  fallback: { deviceId?: string | null; workspaceId?: string | null },
  readConversation: (sessionId: string) =>
    | {
        agentId?: string | null;
        sessionContext?: { deviceId?: unknown; workspaceId?: unknown } | null;
      }
    | null
    | undefined
): { deviceId?: string | null; workspaceId?: string | null } => {
  try {
    const path = new URL(value, URL_FALLBACK_BASE).pathname;
    const match = path.match(/\/session-assets\/([^/]+)\/([^/]+)(?:\/|$)/);
    if (!match) return fallback;
    const owner = decodeURIComponent(match[1]);
    const conversation = readConversation(decodeURIComponent(match[2]));
    if (
      !conversation ||
      (owner !== 'sessions' && conversation.agentId && conversation.agentId !== owner)
    )
      return fallback;
    const device = conversation.sessionContext?.deviceId;
    if (typeof device !== 'string' || !device.trim()) return fallback;
    const workspace = conversation.sessionContext?.workspaceId;
    return {
      deviceId: device.trim(),
      workspaceId: typeof workspace === 'string' ? workspace : undefined,
    };
  } catch {
    return fallback;
  }
};
