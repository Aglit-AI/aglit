import path from 'path';

export type RemoteInfraProviderId = 'cloudflare' | 'aws' | 'gcp' | 'custom';

export type TunnelProviderId = 'trycloudflare' | 'local' | 'aws' | 'gcp' | 'custom' | 'disabled';

export interface RemoteFeatureFlags {
  /**
   * Enables all remote access functionality. Acts as a master switch.
   */
  remoteAccessEnabled: boolean;
  /**
   * Enables TryCloudflare (or other tunnel provider) based MCP/HTTP tunnels.
   */
  tunnelsEnabled: boolean;
  /**
   * Enables remote chat experience that relies on published tunnels.
   */
  publicChatEnabled: boolean;
  /**
   * Enables authenticated user chat experience via remote tunnel.
   */
  userChatEnabled: boolean;
  /**
   * Enables remote MCP tooling (HTTP/SSE proxying).
   */
  remoteMcpEnabled: boolean;
}

export interface RemoteInfraConfig {
  providerId: RemoteInfraProviderId;
  tunnelProviderId: TunnelProviderId;
  domainRoot: string;
  appHostname: string;
  managementApiUrl: string;
  publicApiUrl?: string;
  tunnelBinaryName: string;
  tunnelBinaryPathCandidates: string[];
  features: RemoteFeatureFlags;
}

let cachedConfig: RemoteInfraConfig | null = null;

function parseBooleanEnv(value: string | undefined, fallback: boolean): boolean {
  if (typeof value === 'undefined' || value === null) {
    return fallback;
  }

  const normalized = value.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) {
    return true;
  }
  if (['0', 'false', 'no', 'off'].includes(normalized)) {
    return false;
  }
  return fallback;
}

function normalizeBaseUrl(url: string): string {
  if (!url) {
    return url;
  }
  const trimmed = url.trim();
  if (trimmed.length === 0) {
    return trimmed;
  }
  return trimmed.endsWith('/') ? trimmed.slice(0, -1) : trimmed;
}

const CLOUDFLARED_BINARY_NAMES =
  process.platform === 'win32' ? ['cloudflared.exe', 'cloudflared'] : ['cloudflared'];

function resolveTunnelBinaryCandidates(): string[] {
  const candidates = new Set<string>();

  const pushCandidate = (basePath: string | undefined | null) => {
    if (!basePath) {
      return;
    }
    for (const binary of CLOUDFLARED_BINARY_NAMES) {
      candidates.add(path.join(basePath, binary));
    }
  };

  if (process.resourcesPath) {
    pushCandidate(path.join(process.resourcesPath, 'bin'));
  }

  const home = process.env.HOME || process.env.USERPROFILE;
  if (home) {
    pushCandidate(path.join(home, '.aglit-ai', 'bin'));
  }

  if (process.platform === 'win32') {
    pushCandidate(process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Cloudflared'));
    pushCandidate(
      process.env['PROGRAMFILES(X86)'] &&
        path.join(process.env['PROGRAMFILES(X86)'] as string, 'Cloudflared')
    );
  }

  for (const binary of CLOUDFLARED_BINARY_NAMES) {
    candidates.add(binary);
  }

  return Array.from(candidates);
}

/**
 * Resolve remote infrastructure configuration from environment variables.
 * This centralizes provider, domain, and feature flag decisions so both the
 * Electron runtime and backend services can remain provider agnostic.
 */
export function getRemoteInfraConfig(): RemoteInfraConfig {
  if (cachedConfig) {
    return cachedConfig;
  }

  const providerEnv = process.env.AGLIT_REMOTE_PROVIDER ?? process.env.AGLIT_INFRA_PROVIDER;
  const providerId = (providerEnv?.toLowerCase() as RemoteInfraProviderId) || 'cloudflare';

  const domainRoot =
    process.env.AGLIT_REMOTE_DOMAIN || process.env.DOMAIN || process.env.AGLIT_DOMAIN || 'aglit.ai';

  const defaultAppHostname = `app.${domainRoot}`;
  const appHostname =
    process.env.AGLIT_REMOTE_APP_HOST ||
    process.env.AGLIT_APP_HOST ||
    process.env.AGLIT_DOMAIN_HOST ||
    defaultAppHostname;

  const managementUrlEnv =
    process.env.AGLIT_REMOTE_MANAGEMENT_URL || process.env.AGLIT_DOMAIN_URL || '';
  const managementApiUrl =
    normalizeBaseUrl(
      managementUrlEnv.length > 0 ? managementUrlEnv : `https://${appHostname}/api`
    ) || `https://${appHostname}/api`;

  const publicApiUrlEnv = process.env.AGLIT_PUBLIC_API_URL || process.env.PUBLIC_API_URL;
  const publicApiUrl = publicApiUrlEnv ? normalizeBaseUrl(publicApiUrlEnv) : undefined;

  const masterSwitch = parseBooleanEnv(process.env.AGLIT_REMOTE_ACCESS_ENABLED, true);

  const tunnelsEnabledFallback = providerId === 'cloudflare';
  const tunnelsEnabled = masterSwitch
    ? parseBooleanEnv(process.env.AGLIT_REMOTE_TUNNELS_ENABLED, tunnelsEnabledFallback)
    : false;

  const tunnelProviderEnv = process.env.AGLIT_TUNNEL_PROVIDER?.toLowerCase();
  // Use 'local' provider when AGLIT_TUNNEL_PROVIDER=local (for dev without cloudflared)
  const tunnelProviderId: TunnelProviderId = tunnelsEnabled
    ? (tunnelProviderEnv as TunnelProviderId) ||
      (providerId === 'cloudflare' ? 'trycloudflare' : 'custom')
    : 'disabled';

  const publicChatEnabled = masterSwitch
    ? parseBooleanEnv(
        process.env.AGLIT_REMOTE_PUBLIC_CHAT_ENABLED,
        tunnelsEnabled && providerId === 'cloudflare'
      )
    : false;

  const userChatEnabled = masterSwitch
    ? parseBooleanEnv(
        process.env.AGLIT_REMOTE_USER_CHAT_ENABLED,
        tunnelsEnabled && providerId === 'cloudflare'
      )
    : false;

  const remoteMcpEnabled = masterSwitch
    ? parseBooleanEnv(process.env.AGLIT_REMOTE_MCP_ENABLED, tunnelsEnabled)
    : false;

  cachedConfig = Object.freeze({
    providerId,
    tunnelProviderId,
    domainRoot,
    appHostname,
    managementApiUrl,
    publicApiUrl,
    tunnelBinaryName: process.env.AGLIT_TUNNEL_BINARY || CLOUDFLARED_BINARY_NAMES[0],
    tunnelBinaryPathCandidates: resolveTunnelBinaryCandidates(),
    features: Object.freeze({
      remoteAccessEnabled: masterSwitch,
      tunnelsEnabled,
      publicChatEnabled,
      userChatEnabled,
      remoteMcpEnabled,
    }),
  });

  return cachedConfig;
}

export function resetRemoteInfraConfigCache(): void {
  cachedConfig = null;
}

export function getAppBaseUrl(): string {
  const config = getRemoteInfraConfig();
  return `https://${config.appHostname}`;
}

export function getDomainSuffix(): string {
  const config = getRemoteInfraConfig();
  return `.${config.domainRoot}`;
}

export function getManagementApiBaseUrl(): string {
  return getRemoteInfraConfig().managementApiUrl;
}

/**
 * Get the agent store base URL from environment.
 * Used for publishing and importing agents.
 * Defaults to https://store.aglit.ai in production.
 *
 * Note: In development, VITE_AGENT_STORE_URL points to the frontend (Vite on 7173),
 * but the API (wrangler on 8787/8788) is where archives are served from.
 * Use AGLIT_AGENT_STORE_API_URL to override the API URL in dev if needed.
 */
export function getAgentStoreBaseUrl(): string {
  // First check for explicit API URL (useful in dev where frontend and API are on different ports)
  const apiUrl = process.env.AGLIT_AGENT_STORE_API_URL;
  if (apiUrl) {
    return normalizeBaseUrl(apiUrl);
  }
  // Fall back to general store URL
  const envUrl = process.env.AGLIT_AGENT_STORE_URL || process.env.VITE_AGENT_STORE_URL;
  if (envUrl) {
    return normalizeBaseUrl(envUrl);
  }
  // Default to store subdomain of configured domain
  const config = getRemoteInfraConfig();
  return `https://store.${config.domainRoot}`;
}
