const isRemoteDesktopWebRtcEventsPath = (pathname: string): boolean =>
  pathname.includes('/remote-desktop/webrtc/sessions/') && pathname.endsWith('/events');

export const isLongLivedRemoteChatProxyRequest = (
  requestUrl: string,
  acceptHeader?: string | string[] | null
): boolean => {
  const acceptedTypes = Array.isArray(acceptHeader) ? acceptHeader.join(',') : acceptHeader;
  if (acceptedTypes?.toLowerCase().includes('text/event-stream')) {
    return true;
  }
  if (!requestUrl) {
    return false;
  }
  try {
    const pathname = new URL(requestUrl, 'http://127.0.0.1').pathname;
    return (
      pathname.endsWith('/events/stream') ||
      pathname.endsWith('/chats/active') ||
      pathname.endsWith('/chats/stream') ||
      isRemoteDesktopWebRtcEventsPath(pathname)
    );
  } catch {
    return (
      requestUrl.includes('/events/stream') ||
      requestUrl.includes('/chats/active') ||
      requestUrl.includes('/chats/stream') ||
      (requestUrl.includes('/remote-desktop/webrtc/sessions/') && requestUrl.includes('/events'))
    );
  }
};
