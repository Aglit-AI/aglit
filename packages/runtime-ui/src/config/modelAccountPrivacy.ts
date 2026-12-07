import { isHostedEnvironmentAppHostname, isProductionAppHostname } from '@aglit-ai/types';

function hostnameAccountPrivacy(hostname: string): boolean | undefined {
  if (isHostedEnvironmentAppHostname(hostname)) return false;
  if (isProductionAppHostname(hostname) || hostname === 'aglit.ai') return true;
  return undefined;
}

export function isModelAccountPrivate(): boolean {
  const pagePrivacy = hostnameAccountPrivacy(globalThis.location?.hostname ?? '');
  if (pagePrivacy !== undefined) return pagePrivacy;

  const publicApi = import.meta.env?.VITE_PUBLIC_API_BASE_URL;
  if (publicApi && URL.canParse(publicApi)) {
    const apiPrivacy = hostnameAccountPrivacy(new URL(publicApi).hostname);
    if (apiPrivacy !== undefined) return apiPrivacy;
  }

  return hostnameAccountPrivacy(import.meta.env?.VITE_DOMAIN_NAME ?? '') ?? import.meta.env?.DEV !== true;
}

export function modelAccountDisplayName(label: string, index: number): string {
  return isModelAccountPrivate() ? `Account ${index + 1}` : label;
}
