const AGENT_SCOPED_SESSION_ASSET_RE = /\/session-assets\/(?!sessions(?:\/|$))[^/]+\/[^/]+/;

export const shouldUseAuthenticatedSessionAssetFetch = (
  url: string,
  workspaceScoped: boolean
): boolean => {
  if (!url.includes('/session-assets/')) {
    return false;
  }
  // Agent/session-scoped proof assets must not fall back to one-time URL signatures.
  if (AGENT_SCOPED_SESSION_ASSET_RE.test(url)) {
    return true;
  }
  return workspaceScoped;
};
