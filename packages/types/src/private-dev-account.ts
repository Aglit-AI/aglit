type PrivateDevPublicConfig = {
  appOrigin: string; apiBaseUrl: string; domainRoot: string; googleLoginClientId: string; googleToolsClientId: string; appleClientId: string;
};
declare const __AGLIT_PRIVATE_DEV_PUBLIC_CONFIG__: PrivateDevPublicConfig | undefined;
/** The additive browser alias selects public configuration without changing old native clients. */
export function privateDevAccountValue(
  key: keyof PrivateDevPublicConfig,
  fallback: string,
  options?: { allowConsoleAlias?: boolean },
): string {
  const location = (globalThis as typeof globalThis & { location?: { hostname?: string } }).location;
  const authorizedHost = location?.hostname === 'dev.aglit.ai' ||
    (options?.allowConsoleAlias === true && location?.hostname === 'console.dev.aglit.ai');
  if (!authorizedHost ||
      typeof __AGLIT_PRIVATE_DEV_PUBLIC_CONFIG__ === 'undefined' ||
      __AGLIT_PRIVATE_DEV_PUBLIC_CONFIG__.appOrigin !== 'https://dev.aglit.ai') return fallback;
  const value = __AGLIT_PRIVATE_DEV_PUBLIC_CONFIG__[key];
  return typeof value === 'string' && value ? value : fallback;
}
