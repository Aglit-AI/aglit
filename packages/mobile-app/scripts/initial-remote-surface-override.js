const SHARED_ENDPOINT_PREFIXES = [
  'EXPO_PUBLIC_API_BASE_URL',
  'EXPO_PUBLIC_CHAT_HOST_URL',
  'EXPO_PUBLIC_REMOTE_ACCESS_API_URL',
  'EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL',
];
const PLATFORM_SUFFIXES = ['IOS', 'ANDROID', 'MACOS', 'WINDOWS'];

function applyInitialSharedEndpointOverrides(environment, initialEnvironment) {
  const applied = {};
  for (const prefix of SHARED_ENDPOINT_PREFIXES) {
    const shared = initialEnvironment[prefix];
    const normalized = typeof shared === 'string' ? shared.trim() : '';
    if (!normalized) {
      continue;
    }

    const keys = [prefix, ...PLATFORM_SUFFIXES.map(suffix => `${prefix}_${suffix}`)];
    for (const key of keys) {
      const initialPlatformValue = initialEnvironment[key];
      if (typeof initialPlatformValue === 'string' && initialPlatformValue.trim().length > 0) {
        environment[key] = initialPlatformValue.trim();
        continue;
      }
      environment[key] = normalized;
    }
    applied[prefix] = normalized;
  }
  return applied;
}

module.exports = {
  applyInitialSharedEndpointOverrides,
  SHARED_ENDPOINT_PREFIXES,
};
