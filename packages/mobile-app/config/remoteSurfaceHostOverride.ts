export type MobileRuntimePlatform = 'android' | 'ios' | 'other';

export const resolveRemoteSurfaceHostOverride = (input: {
  android?: string;
  fallback?: string;
  ios?: string;
  platform: MobileRuntimePlatform;
  shared?: string;
}): string => {
  const platformValue =
    input.platform === 'ios' ? input.ios : input.platform === 'android' ? input.android : undefined;
  return [platformValue, input.shared, input.fallback]
    .find(value => typeof value === 'string' && value.trim().length > 0)
    ?.trim() ?? '';
};
