export const VITE_DEV_RUNTIME_ASSET_PREFIXES = [
  '/@vite',
  '/@vite-plugin-checker-runtime',
  '/@id',
  '/@fs',
  '/@react-refresh',
  '/src',
  '/shared',
  '/node_modules',
  '/.cache/vite/desktop/deps',
  '/assets',
] as const;

export const isViteDevRuntimeAssetPath = (pathname: string): boolean =>
  VITE_DEV_RUNTIME_ASSET_PREFIXES.some(
    prefix => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
