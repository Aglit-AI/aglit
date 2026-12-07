import { isHostedEnvironmentAppHostname, isProductionAppHostname } from '@aglit-ai/types';

function hostnameCostVisibility(hostname: string): boolean | undefined {
  if (isHostedEnvironmentAppHostname(hostname)) return true;
  if (isProductionAppHostname(hostname) || hostname === 'aglit.ai') return false;
  return undefined;
}

export function resolveModelCostVisibility(
  hostname: string,
  publicApi: string | undefined,
  domain: string | undefined,
  localDevelopment: boolean,
): boolean {
  const pageVisibility = hostnameCostVisibility(hostname);
  if (pageVisibility !== undefined) return pageVisibility;

  if (publicApi && URL.canParse(publicApi)) {
    const apiVisibility = hostnameCostVisibility(new URL(publicApi).hostname);
    if (apiVisibility !== undefined) return apiVisibility;
  }

  return hostnameCostVisibility(domain ?? '') ?? localDevelopment;
}

export function isModelCostVisible(): boolean {
  return resolveModelCostVisibility(
    globalThis.location?.hostname ?? '',
    import.meta.env?.VITE_PUBLIC_API_BASE_URL,
    import.meta.env?.VITE_DOMAIN_NAME,
    import.meta.env?.DEV === true,
  );
}
