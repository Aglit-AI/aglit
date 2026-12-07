const MOBILE_DESKTOP_CONTROL_BANNER_TOP_CLASS_NAME =
  'top-[calc(max(var(--aglit-native-safe-area-top,0px),env(safe-area-inset-top,0px))+3.5rem)]';

// On a phone in full screen the control banner sits at the bottom, above the stream
// toolbar and within thumb reach. The web keeps it at the top.
const MOBILE_FULLSCREEN_DESKTOP_CONTROL_BANNER_CLASS_NAME =
  'bottom-[calc(max(var(--aglit-native-safe-area-bottom,0px),env(safe-area-inset-bottom,0px))+3.5rem)]';

export const resolveDesktopControlBannerTopClassName = (mobileClient: boolean, fullscreen = false): string =>
  mobileClient
    ? fullscreen ? MOBILE_FULLSCREEN_DESKTOP_CONTROL_BANNER_CLASS_NAME : MOBILE_DESKTOP_CONTROL_BANNER_TOP_CLASS_NAME
    : 'top-4';

export const resolveDesktopControlBannerPointerEventsClassName = (input: {
  canTakeControl: boolean;
  hasActionCta?: boolean;
}): 'pointer-events-auto' | 'pointer-events-none' =>
  input.canTakeControl || input.hasActionCta ? 'pointer-events-auto' : 'pointer-events-none';

export const shouldRequestDesktopControlForActivation = (input: {
  phase: 'click' | 'pointer-down' | 'touch-start';
  pointerType?: string;
}): boolean => {
  if (input.phase === 'touch-start') {
    return true;
  }
  const isDirectTouch = input.pointerType === 'touch' || input.pointerType === 'pen';
  return input.phase === 'pointer-down' ? isDirectTouch : !isDirectTouch;
};

/**
 * Phone-sized stream viewers keep their actions at the bottom, within thumb reach:
 * the phone app, narrow screens, and short touch screens (a phone in landscape).
 */
export const isPhoneSizedStreamViewport = (
  viewport: { width: number; height: number } | null | undefined,
  mobileClient = false,
): boolean => {
  if (mobileClient) return true;
  if (!viewport) return false;
  if (viewport.width < 640) return true;
  const coarsePointer = typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)').matches ?? false);
  return coarsePointer && Math.min(viewport.width, viewport.height) < 500;
};

export const PHONE_STREAM_SAFE_AREA_BOTTOM =
  'max(var(--aglit-native-safe-area-bottom, 0px), env(safe-area-inset-bottom, 0px))';
