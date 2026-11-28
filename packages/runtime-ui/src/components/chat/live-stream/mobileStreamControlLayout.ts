const MOBILE_DESKTOP_CONTROL_BANNER_TOP_CLASS_NAME =
  'top-[calc(max(var(--aglit-native-safe-area-top,0px),env(safe-area-inset-top,0px))+3.5rem)]';

export const resolveDesktopControlBannerTopClassName = (mobileClient: boolean): string =>
  mobileClient ? MOBILE_DESKTOP_CONTROL_BANNER_TOP_CLASS_NAME : 'top-4';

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
