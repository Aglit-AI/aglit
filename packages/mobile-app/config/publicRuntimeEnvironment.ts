// Expo exposes public configuration only through statically named accesses.
// Keep platform selection after these accesses so Metro can transform every value.
export const resolvePublicRuntimeEnvironment = (
  key: PublicRuntimeEnvironmentKey,
  platform: string,
  fallback = ''
): string => {
  const values = {
    ENVIRONMENT: {
      shared: process.env.EXPO_PUBLIC_ENVIRONMENT,
      ios: process.env.EXPO_PUBLIC_ENVIRONMENT_IOS,
      android: process.env.EXPO_PUBLIC_ENVIRONMENT_ANDROID,
      macos: process.env.EXPO_PUBLIC_ENVIRONMENT_MACOS,
      windows: process.env.EXPO_PUBLIC_ENVIRONMENT_WINDOWS,
    },
    API_BASE_URL: {
      shared: process.env.EXPO_PUBLIC_API_BASE_URL,
      ios: process.env.EXPO_PUBLIC_API_BASE_URL_IOS,
      android: process.env.EXPO_PUBLIC_API_BASE_URL_ANDROID,
      macos: process.env.EXPO_PUBLIC_API_BASE_URL_MACOS,
      windows: process.env.EXPO_PUBLIC_API_BASE_URL_WINDOWS,
    },
    REMOTE_ACCESS_API_URL: {
      shared: process.env.EXPO_PUBLIC_REMOTE_ACCESS_API_URL,
      ios: process.env.EXPO_PUBLIC_REMOTE_ACCESS_API_URL_IOS,
      android: process.env.EXPO_PUBLIC_REMOTE_ACCESS_API_URL_ANDROID,
      macos: process.env.EXPO_PUBLIC_REMOTE_ACCESS_API_URL_MACOS,
      windows: process.env.EXPO_PUBLIC_REMOTE_ACCESS_API_URL_WINDOWS,
    },
    DOMAIN: {
      shared: process.env.EXPO_PUBLIC_DOMAIN,
      ios: process.env.EXPO_PUBLIC_DOMAIN_IOS,
      android: process.env.EXPO_PUBLIC_DOMAIN_ANDROID,
      macos: process.env.EXPO_PUBLIC_DOMAIN_MACOS,
      windows: process.env.EXPO_PUBLIC_DOMAIN_WINDOWS,
    },
    REMOTE_SURFACE_HOST_URL: {
      shared: process.env.EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL,
      ios: process.env.EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL_IOS,
      android: process.env.EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL_ANDROID,
      macos: process.env.EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL_MACOS,
      windows: process.env.EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL_WINDOWS,
    },
    NATIVE_RUNTIME_UI_URL: {
      shared: process.env.EXPO_PUBLIC_NATIVE_RUNTIME_UI_URL,
      ios: process.env.EXPO_PUBLIC_NATIVE_RUNTIME_UI_URL_IOS,
      android: process.env.EXPO_PUBLIC_NATIVE_RUNTIME_UI_URL_ANDROID,
      macos: process.env.EXPO_PUBLIC_NATIVE_RUNTIME_UI_URL_MACOS,
      windows: process.env.EXPO_PUBLIC_NATIVE_RUNTIME_UI_URL_WINDOWS,
    },
    GOOGLE_OAUTH_REDIRECT_URI: {
      shared: process.env.EXPO_PUBLIC_GOOGLE_OAUTH_REDIRECT_URI,
      ios: process.env.EXPO_PUBLIC_GOOGLE_OAUTH_REDIRECT_URI_IOS,
      android: process.env.EXPO_PUBLIC_GOOGLE_OAUTH_REDIRECT_URI_ANDROID,
      macos: process.env.EXPO_PUBLIC_GOOGLE_OAUTH_REDIRECT_URI_MACOS,
      windows: process.env.EXPO_PUBLIC_GOOGLE_OAUTH_REDIRECT_URI_WINDOWS,
    },
    FACEBOOK_OAUTH_REDIRECT_URI: {
      shared: process.env.EXPO_PUBLIC_FACEBOOK_OAUTH_REDIRECT_URI,
      ios: process.env.EXPO_PUBLIC_FACEBOOK_OAUTH_REDIRECT_URI_IOS,
      android: process.env.EXPO_PUBLIC_FACEBOOK_OAUTH_REDIRECT_URI_ANDROID,
      macos: process.env.EXPO_PUBLIC_FACEBOOK_OAUTH_REDIRECT_URI_MACOS,
      windows: process.env.EXPO_PUBLIC_FACEBOOK_OAUTH_REDIRECT_URI_WINDOWS,
    },
    APPLE_OAUTH_REDIRECT_URI: {
      shared: process.env.EXPO_PUBLIC_APPLE_OAUTH_REDIRECT_URI,
      ios: process.env.EXPO_PUBLIC_APPLE_OAUTH_REDIRECT_URI_IOS,
      android: process.env.EXPO_PUBLIC_APPLE_OAUTH_REDIRECT_URI_ANDROID,
      macos: process.env.EXPO_PUBLIC_APPLE_OAUTH_REDIRECT_URI_MACOS,
      windows: process.env.EXPO_PUBLIC_APPLE_OAUTH_REDIRECT_URI_WINDOWS,
    },
    X_OAUTH_REDIRECT_URI: {
      shared: process.env.EXPO_PUBLIC_X_OAUTH_REDIRECT_URI,
      ios: process.env.EXPO_PUBLIC_X_OAUTH_REDIRECT_URI_IOS,
      android: process.env.EXPO_PUBLIC_X_OAUTH_REDIRECT_URI_ANDROID,
      macos: process.env.EXPO_PUBLIC_X_OAUTH_REDIRECT_URI_MACOS,
      windows: process.env.EXPO_PUBLIC_X_OAUTH_REDIRECT_URI_WINDOWS,
    },
  };
  const entry = values[key];
  const platformValue = entry[platform as keyof typeof entry];
  return (
    [platformValue, entry.shared]
      .find(value => typeof value === 'string' && value.trim())
      ?.trim() ?? fallback
  );
};

export type PublicRuntimeEnvironmentKey =
  | 'ENVIRONMENT'
  | 'API_BASE_URL'
  | 'REMOTE_ACCESS_API_URL'
  | 'DOMAIN'
  | 'REMOTE_SURFACE_HOST_URL'
  | 'NATIVE_RUNTIME_UI_URL'
  | 'GOOGLE_OAUTH_REDIRECT_URI'
  | 'FACEBOOK_OAUTH_REDIRECT_URI'
  | 'APPLE_OAUTH_REDIRECT_URI'
  | 'X_OAUTH_REDIRECT_URI';
