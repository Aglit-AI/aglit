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
