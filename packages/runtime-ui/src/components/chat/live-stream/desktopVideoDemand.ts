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

export function observeChatActivity(
  send: (reduced: boolean) => void,
  surface: { readonly current: HTMLElement | null }
) {
  let reduced = false;
  let timer: number | undefined;
  const restore = () => {
    if (reduced) send(false);
    reduced = false;
  };
  const activity = (event: Event) => {
    if (!(event.target instanceof Element)) return;
    if (event.type === 'pointermove' && !(event as PointerEvent).buttons) return;
    if (surface.current?.contains(event.target)) {
      if (reduced) {
        window.clearTimeout(timer);
        restore();
      }
      return;
    }
    if (event.type === 'pointerdown') return;
    if (event.type === 'keydown' &&
        !['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes((event as KeyboardEvent).key)) return;
    if (!event.target.closest(
      '.aglit-web-mini-chat, .aglit-new-chat-composer-surface, .aglit-new-chat-composer, .chat-input-mobile-field, .session-timeline-virtuoso'
    )) return;
    if (!reduced) send(true);
    reduced = true;
    window.clearTimeout(timer);
    timer = window.setTimeout(restore, 1500);
  };
  // Transcript updates can scroll the chat after a remote action. Only user
  // gestures (including scrollbar drags) should request a smaller video.
  const events = ['input', 'compositionupdate', 'wheel', 'touchmove', 'keydown', 'pointerdown', 'pointermove'];
  for (const name of events) document.addEventListener(name, activity, { capture: true, passive: true });
  return () => {
    for (const name of events) document.removeEventListener(name, activity, true);
    window.clearTimeout(timer);
    restore();
  };
}
