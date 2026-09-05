export const shouldUseAuthenticatedSessionAssetFetch = (
  url: string,
  _workspaceScoped: boolean
): boolean => {
  // All session-asset proof media must use authenticated fetch. One-time URL
  // signatures expire across reload, which leaves image/video cards blank.
  return url.includes('/session-assets/');
};
