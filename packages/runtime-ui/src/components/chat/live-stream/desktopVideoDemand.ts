// Only change the requesting peer's encoding, never the shared capture track.
export const DESKTOP_VIDEO_DEMAND = 'aglit-desktop-video-demand';

export const DESKTOP_SOURCE_KEY = 'aglit.desktopWeb.previewSourceDeviceId';

export function isLocalDesktop(source?: string | null, target?: string | null) {
  return Boolean(source && source === target);
}

export function desktopEncodingLimit(
  width: number | undefined, height: number | undefined, reduced: boolean,
  maxFramerate: number, scaleResolutionDownBy: number
) {
  if (!reduced) return { maxFramerate, scaleResolutionDownBy };
  return {
    maxFramerate: Math.min(15, maxFramerate),
    scaleResolutionDownBy: Math.max(scaleResolutionDownBy,
      (width || 2560) / 1280, (height || 1440) / 720),
  };
}

export function observeChatActivity(send: (reduced: boolean) => void) {
  let reduced = false;
  let timer: number | undefined;
  const restore = () => {
    if (reduced) send(false);
    reduced = false;
  };
  const activity = (event: Event) => {
    if (!(event.target instanceof Element) || !event.target.closest(
      '.aglit-web-mini-chat, .aglit-new-chat-composer-surface, .aglit-new-chat-composer, .chat-input-mobile-field, .session-timeline-virtuoso'
    )) return;
    if (!reduced) send(true);
    reduced = true;
    window.clearTimeout(timer);
    timer = window.setTimeout(restore, 1500);
  };
  const events = ['input', 'compositionupdate', 'scroll', 'wheel', 'touchmove'];
  for (const name of events) document.addEventListener(name, activity, { capture: true, passive: true });
  return () => {
    for (const name of events) document.removeEventListener(name, activity, true);
    window.clearTimeout(timer);
    restore();
  };
}
