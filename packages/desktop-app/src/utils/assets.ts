const base = import.meta.env.BASE_URL ?? '/';

/**
 * Check if we're running in a remote chat context.
 * Remote chat pages can be detected by:
 * 1. __CHAT_MODE__ being set to 'public' or 'user'
 * 2. __AGENT_CONFIG__ being injected (indicates remote chat page)
 * 3. URL path containing '/remote-chat' or '/public-chat'
 */
function isRemoteChatMode(): boolean {
  if (typeof window === 'undefined') return false;

  // Check __CHAT_MODE__ first (most reliable)
  const chatMode = (window as any).__CHAT_MODE__;
  if (chatMode === 'public' || chatMode === 'user') {
    return true;
  }

  // Check for injected agent config (indicates remote chat)
  if ((window as any).__AGENT_CONFIG__ || (window as any).__AGENT_ID__) {
    return true;
  }

  // Check URL path as fallback
  const path = window.location?.pathname ?? '';
  if (path.includes('/remote-chat') || path.includes('/public-chat')) {
    return true;
  }

  return false;
}

export function getAssetPath(fileName: string): string {
  const isRemote = isRemoteChatMode();
  const effectiveBase = isRemote ? '/' : base;

  if (!fileName) {
    return effectiveBase;
  }

  const result = effectiveBase.endsWith('/')
    ? `${effectiveBase}${fileName}`
    : `${effectiveBase}/${fileName}`;

  // Debug logging for remote chat mode
  if (isRemote && typeof console !== 'undefined') {
    console.debug(`[getAssetPath] Remote mode: ${fileName} -> ${result}`);
  }

  return result;
}
