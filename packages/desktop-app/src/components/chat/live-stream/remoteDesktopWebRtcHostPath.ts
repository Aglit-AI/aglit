export const LOOPBACK_HOST_WEBRTC_PREFIX = '/remote-desktop-host';

export const buildLoopbackHostWebRtcPath = (params: {
  path: string;
  pageSearch?: string;
  workspaceId?: string | null;
  deviceId?: string | null;
  apiKey?: string | null;
}): string => {
  const url = new URL(params.path, 'http://localhost');
  const pageSearchParams = new URLSearchParams(params.pageSearch ?? '');

  for (const [key, value] of pageSearchParams.entries()) {
    if (!url.searchParams.has(key)) {
      url.searchParams.set(key, value);
    }
  }

  if (!url.searchParams.has('workspaceId') && params.workspaceId) {
    url.searchParams.set('workspaceId', params.workspaceId);
  }

  if (!url.searchParams.has('deviceId') && params.deviceId) {
    url.searchParams.set('deviceId', params.deviceId);
  }

  if (!url.searchParams.has('apiKey') && !url.searchParams.has('api_key') && params.apiKey) {
    url.searchParams.set('apiKey', params.apiKey);
  }

  return `${LOOPBACK_HOST_WEBRTC_PREFIX}${url.pathname}${url.search}`;
};
