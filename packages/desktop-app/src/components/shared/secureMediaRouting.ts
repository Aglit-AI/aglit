export const shouldUseAuthenticatedSessionAssetFetch = (
  url: string,
  workspaceScoped: boolean
): boolean => workspaceScoped && url.includes('/session-assets/');
