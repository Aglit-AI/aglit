export const shouldRequireNativeLoginAfterRemoteRepair = (
  repaired: boolean,
  publicLoginRequired: boolean
): boolean => !repaired && publicLoginRequired;
