export type CloudflareRealtimeConfigEnv = {
  CLOUDFLARE_REALTIME_APP_ID?: string;
  CLOUDFLARE_REALTIME_API_TOKEN?: string;
};

const configuredValue = (value: string | undefined): string => value?.trim() ?? '';

export const getCloudflareRealtimeHealth = (env: CloudflareRealtimeConfigEnv) => {
  const appIdConfigured = Boolean(configuredValue(env.CLOUDFLARE_REALTIME_APP_ID));
  const apiTokenConfigured = Boolean(configuredValue(env.CLOUDFLARE_REALTIME_API_TOKEN));
  const configured = appIdConfigured && apiTokenConfigured;
  return {
    status: configured ? ('configured' as const) : ('unconfigured' as const),
    configured,
    appIdConfigured,
    apiTokenConfigured,
  };
};

