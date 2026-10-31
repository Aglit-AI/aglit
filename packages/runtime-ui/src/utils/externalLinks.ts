const EXTERNAL_LINK_PATTERN = /^(https?:\/\/|mailto:)/i;

export const isExternalLink = (href: string | null | undefined): boolean => {
  if (typeof href !== 'string') {
    return false;
  }
  const trimmed = href.trim();
  if (!trimmed) {
    return false;
  }
  return EXTERNAL_LINK_PATTERN.test(trimmed);
};

export const openExternalUrl = (href: string | null | undefined): boolean => {
  if (!isExternalLink(href) || typeof href !== 'string') {
    return false;
  }
  const trimmedHref = href.trim();
  if (typeof window === 'undefined') {
    return false;
  }
  const mobileBridge = (window as unknown as { ReactNativeWebView?: { postMessage(message: string): void } }).ReactNativeWebView;
  if (typeof mobileBridge?.postMessage === 'function') {
    mobileBridge.postMessage(JSON.stringify({ type: 'mobileOpenExternalUrl', url: trimmedHref }));
    return true;
  }
  const openExternal = window.electronAPI?.openExternal;
  if (typeof openExternal !== 'function') {
    return false;
  }
  void openExternal(trimmedHref);
  return true;
};
