const MOBILE_DESKTOP_CONTROL_BANNER_TOP_CLASS_NAME =
  'top-[calc(max(var(--aglit-native-safe-area-top,0px),env(safe-area-inset-top,0px))+3.5rem)]';

// On a phone in full screen the control status sits at the bottom, above the stream
// toolbar and within thumb reach. The web keeps it at the top.
const MOBILE_FULLSCREEN_DESKTOP_CONTROL_BANNER_CLASS_NAME =
  'bottom-[calc(max(var(--aglit-native-safe-area-bottom,0px),env(safe-area-inset-bottom,0px))+3.5rem)]';

export const resolveDesktopControlBannerTopClassName = (mobileClient: boolean, fullscreen = false): string =>
  mobileClient
    ? fullscreen ? MOBILE_FULLSCREEN_DESKTOP_CONTROL_BANNER_CLASS_NAME : MOBILE_DESKTOP_CONTROL_BANNER_TOP_CLASS_NAME
    : 'top-4';

export const shouldRequestDesktopControlForActivation = (input: {
  phase: 'click' | 'pointer-down';
  pointerType?: string;
}): boolean => {
  const isDirectTouch = input.pointerType === 'touch' || input.pointerType === 'pen';
  return input.phase === 'pointer-down' ? isDirectTouch : !isDirectTouch;
};
