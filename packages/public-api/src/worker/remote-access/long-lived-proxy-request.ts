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

/** Native voice may resume its admitted chat owner before WebRTC negotiation. */
export const isNativeVoiceOfferProxyRequest = (method: string, requestUrl: string): boolean => {
  if (method.toUpperCase() !== 'POST') return false;
  try {
    return /^\/(?:remote-access\/api\/|api\/)?chats\/[A-Za-z0-9._-]{1,128}\/voice\/offer$/.test(
      new URL(requestUrl, 'http://127.0.0.1').pathname
    );
  } catch { return false; }
};
