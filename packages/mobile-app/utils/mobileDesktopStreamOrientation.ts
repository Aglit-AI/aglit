export type MobileOrientationLock = {
  lockLandscape?: () => Promise<boolean>;
  lockPortrait?: () => Promise<boolean>;
  unlockAll?: () => Promise<boolean>;
};

export const applyMobileDesktopStreamOrientation = async (
  orientationLock: MobileOrientationLock | undefined,
  fullscreen: boolean
): Promise<void> => {
  if (fullscreen) {
    await orientationLock?.lockLandscape?.();
    return;
  }
  if (orientationLock?.lockPortrait) {
    await orientationLock.lockPortrait();
    return;
  }
  await orientationLock?.unlockAll?.();
};
