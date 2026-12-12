import {selectedAccountServerOrigin} from '../services/user/account-server-state';
import { PathManager } from '../utils/path-manager';

export type RemoteInfraProviderId = 'cloudflare' | 'aws' | 'gcp' | 'custom';

export type TunnelProviderId = 'trycloudflare' | 'aws' | 'gcp' | 'custom' | 'disabled';

export interface RemoteFeatureFlags {
  /**
   * Enables all remote access functionality. Acts as a master switch.
   */
  remoteAccessEnabled: boolean;
  /**
   * Enables managed tunnel-provider based MCP/HTTP tunnels.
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
let cachedAccountOrigin:string|null|undefined;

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
  return PathManager.getCloudflaredBinaryCandidates();
}

/**
 * Resolve remote infrastructure configuration from environment variables.
 * This centralizes provider, domain, and feature flag decisions so both the
 * Electron runtime and backend services can remain provider agnostic.
 */
export function getRemoteInfraConfig(accountOrigin: string | null = selectedAccountServerOrigin()): RemoteInfraConfig {
  if (cachedConfig && cachedAccountOrigin===accountOrigin) {
    return cachedConfig;
  }

  const providerEnv = process.env.AGLIT_REMOTE_PROVIDER ?? process.env.AGLIT_INFRA_PROVIDER;
  const providerId = accountOrigin?'custom':(providerEnv?.toLowerCase() as RemoteInfraProviderId) || 'cloudflare';

  const domainRoot = accountOrigin?new URL(accountOrigin).hostname:
    process.env.AGLIT_REMOTE_DOMAIN || process.env.DOMAIN || process.env.AGLIT_DOMAIN ||
    ((process.env.AGLIT_RUNTIME_MODE || process.env.NODE_ENV) === 'development' ? 'aglit.app' : 'aglit.ai');

  const defaultAppHostname = `console.${domainRoot}`;
  const appHostname = accountOrigin?new URL(accountOrigin).host:
    process.env.AGLIT_REMOTE_APP_HOST ||
    process.env.AGLIT_APP_HOST ||
    process.env.AGLIT_DOMAIN_HOST ||
    defaultAppHostname;

  const managementUrlEnv =
    process.env.AGLIT_REMOTE_MANAGEMENT_URL || process.env.AGLIT_DOMAIN_URL || '';
  const managementBase = accountOrigin?accountOrigin+'/api':
    normalizeBaseUrl(
      managementUrlEnv.length > 0 ? managementUrlEnv : `https://${appHostname}/api`
    ) || `https://${appHostname}/api`;

  const publicApiUrlEnv = process.env.AGLIT_PUBLIC_API_URL || process.env.AGLIT_PUBLIC_API_BASE_URL || process.env.PUBLIC_API_URL;
  const publicBase = accountOrigin?accountOrigin+'/api':publicApiUrlEnv ? normalizeBaseUrl(publicApiUrlEnv) : undefined;

  // Legacy hosted installs pointed API requests at the static web app.
  // Only migrate that exact hosted endpoint. Keep UI and account-server origins separate.
  const legacyHostedApi = (base: string) =>
    providerId === 'cloudflare' && /^https:\/\/app\.aglit\.ai(?::443)?(?:\/api)?\/?$/i.test(base);
  const managementApiUrl = legacyHostedApi(managementBase)
    ? 'https://console.aglit.ai/api' : managementBase;
  const publicApiUrl = publicBase && legacyHostedApi(publicBase)
    ? 'https://console.aglit.ai' : publicBase;

  const managedRuntime = process.env.AGLIT_MANAGED_DEVICE === '1' ||
    process.env.AGLIT_MANAGED_RUNTIME === '1';
  // A CLI mini computer is a computer of its own: like this machine, it publishes
  // only after its signed-in owner turns Anywhere Access on. Older Host guests keep
  // their launch flag.
  const masterSwitch = accountOrigin?true:process.env.AGLIT_LOCAL_GUEST === '1'
    ? process.argv.includes('--aglit-mini-computer-cli') || parseBooleanEnv(process.env.AGLIT_LOCAL_GUEST_REMOTE_PUBLISHING_ENABLED, false)
    : parseBooleanEnv(process.env.AGLIT_REMOTE_ACCESS_ENABLED, managedRuntime);

  const tunnelsEnabledFallback = providerId === 'cloudflare';
  const tunnelsEnabled = !accountOrigin && masterSwitch
    ? parseBooleanEnv(process.env.AGLIT_REMOTE_TUNNELS_ENABLED, tunnelsEnabledFallback)
    : false;

  const rawTunnelProviderEnv = process.env.AGLIT_TUNNEL_PROVIDER?.trim().toLowerCase();
  const tunnelProviderEnv: TunnelProviderId | undefined =
    rawTunnelProviderEnv === 'trycloudflare' ||
    rawTunnelProviderEnv === 'aws' ||
    rawTunnelProviderEnv === 'gcp' ||
    rawTunnelProviderEnv === 'custom' ||
    rawTunnelProviderEnv === 'disabled'
      ? rawTunnelProviderEnv
      : undefined;
  if (rawTunnelProviderEnv && !tunnelProviderEnv) {
    console.warn(
      `[RemoteConfig] Ignoring unsupported AGLIT_TUNNEL_PROVIDER="${rawTunnelProviderEnv}"; using ${providerId === 'cloudflare' ? 'trycloudflare' : 'custom'}`
    );
  }
  const defaultTunnelProviderId: TunnelProviderId =
    providerId === 'cloudflare' ? 'trycloudflare' : 'custom';
  const tunnelProviderId: TunnelProviderId = tunnelsEnabled
    ? tunnelProviderEnv || defaultTunnelProviderId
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
        (Boolean(accountOrigin)||tunnelsEnabled) && (Boolean(accountOrigin)||providerId === 'cloudflare')
      )
    : false;

  const remoteMcpEnabled = masterSwitch
    ? parseBooleanEnv(process.env.AGLIT_REMOTE_MCP_ENABLED, tunnelsEnabled)
    : false;

  cachedAccountOrigin=accountOrigin;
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
  const selected=selectedAccountServerOrigin();if(selected)return selected;
  const config = getRemoteInfraConfig(null);
  const explicitAppHost = process.env.AGLIT_REMOTE_APP_HOST || process.env.AGLIT_APP_HOST || process.env.AGLIT_DOMAIN_HOST;
  if (config.publicApiUrl) {
    const publicUrl = new URL(config.publicApiUrl);
    if (!explicitAppHost || explicitAppHost === publicUrl.host) return publicUrl.origin;
  }
  return `https://${config.appHostname}`;
}

export function getDomainSuffix(): string {
  const config = getRemoteInfraConfig();
  return `.${config.domainRoot}`;
}

export function getManagementApiBaseUrl(): string {
  return getRemoteInfraConfig().managementApiUrl;
}

export function getPublicApiBaseUrl(): string {
  return selectedAccountServerOrigin() ?? getDefaultPublicApiBaseUrl();
}

/** Hosted/dev endpoint before an account-specific selection is applied. */
export function getDefaultPublicApiBaseUrl(): string {
  const config = getRemoteInfraConfig(null);
  return config.publicApiUrl || config.managementApiUrl.replace(/\/api\/?$/, '');
}
