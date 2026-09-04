export const shouldRequireNativeLoginAfterRemoteRepair = (
  repaired: boolean,
  publicLoginRequired: boolean
): boolean => !repaired && publicLoginRequired;

export const shouldShowNativeLoginScreen = (
  hasSession: boolean,
  publicLoginRequired: boolean
): boolean => !hasSession || publicLoginRequired;

export const isMobileWebLoginUrl = (url: string | null | undefined): boolean => {
  if (!url) {
    return false;
  }
  try {
    const parsed = new URL(url);
    return parsed.searchParams.get('login') === '1';
  } catch {
    return /[?&]login=1(?:&|$)/.test(url);
  }
};
