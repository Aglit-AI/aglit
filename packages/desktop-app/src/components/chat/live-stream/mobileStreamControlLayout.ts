const MOBILE_DESKTOP_CONTROL_BANNER_TOP_CLASS_NAME =
  'top-[max(3.75rem,calc(var(--aglit-native-safe-area-top,env(safe-area-inset-top,0px))+0.5rem))]';

export const resolveDesktopControlBannerTopClassName = (mobileClient: boolean): string =>
  mobileClient ? MOBILE_DESKTOP_CONTROL_BANNER_TOP_CLASS_NAME : 'top-4';