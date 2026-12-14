import { requireOptionalNativeModule } from 'expo-modules-core';

// ExponentConstants.manifest is the installed build's embedded app config, even
// while expo-updates runs a web-hosted bundle. Its extra.aglitPublicEnv holds the
// EXPO_PUBLIC values that build was compiled with (see app.config.js).
const embedded: Readonly<Record<string, string>> = (() => {
  try {
    const raw = requireOptionalNativeModule<{ manifest?: unknown }>('ExponentConstants')?.manifest;
    const config = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const values = (config as { extra?: { aglitPublicEnv?: unknown } } | null)?.extra?.aglitPublicEnv;
    if (!values || typeof values !== 'object' || Array.isArray(values)) return {};
    return Object.freeze(Object.fromEntries(Object.entries(values)
      .filter(([key, value]) => key.startsWith('EXPO_PUBLIC_') && typeof value === 'string')));
  } catch {
    return {};
  }
})();

/** Prefer the value compiled into this bundle; otherwise use the installed build's. */
export function publicEnv(compiled: string | undefined, name: string): string | undefined {
  return compiled ?? embedded[name];
}
