export type MobileRuntimePlatform = 'android' | 'ios' | 'other';

export const resolveRemoteSurfaceHostOverride = (input: {
  android?: string;
  fallback?: string;
  ios?: string;
  platform: MobileRuntimePlatform;
  shared?: string;
}): string => {
  const platformValue =
    input.platform === 'ios' ? input.ios : input.platform === 'android' ? input.android : undefined;
  return (
    [platformValue, input.shared, input.fallback]
      .find(value => typeof value === 'string' && value.trim().length > 0)
      ?.trim() ?? ''
  );
};

const DEFAULT_DEV_CLIENT_LOCAL_SURFACE_HOST = 'https://app.aglit.dev';

export const preferDevClientLocalSurfaceHost = (input: {
  isDev: boolean;
  hostUrl: string;
  localSurfaceHostUrl?: string;
}): string => {
  if (!input.hostUrl.trim()) {
    const localSurfaceHostUrl =
      input.localSurfaceHostUrl?.trim() || DEFAULT_DEV_CLIENT_LOCAL_SURFACE_HOST;
    return localSurfaceHostUrl.replace(/\/+$/, '');
  }
  if (!input.isDev) {
    return input.hostUrl;
  }
  try {
    if (new URL(input.hostUrl).hostname !== 'app.aglit.ai') {
      return input.hostUrl;
    }
  } catch {
    return input.hostUrl;
  }
  const localSurfaceHostUrl =
    input.localSurfaceHostUrl?.trim() || DEFAULT_DEV_CLIENT_LOCAL_SURFACE_HOST;
  return localSurfaceHostUrl.replace(/\/+$/, '');
};

const formatUsbViteOrigin = (usbTunnelHost: string): string => {
  const host = usbTunnelHost.replace(/^\[/, '').replace(/\]$/, '');
  // Physical iOS loads the local app Vite surface, not desktop Vite on 5174.
  return host.includes(':') ? 'http://[' + host + ']:6173' : 'http://' + host + ':6173';
};

export const rewritePhysicalIosViteSurfaceHost = (input: {
  hostUrl: string;
  isDev: boolean;
  isIos: boolean;
  usbTunnelHost?: string;
}): string => {
  if (!input.isDev || !input.isIos) {
    return input.hostUrl;
  }
  const usbTunnelHost = input.usbTunnelHost?.trim();
  if (!usbTunnelHost) {
    return input.hostUrl;
  }
  try {
    const hostname = new URL(input.hostUrl).hostname;
    const shouldRewrite =
      hostname.endsWith('.local') ||
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === 'app.aglit.dev' ||
      hostname.endsWith('.aglit.dev');
    if (!shouldRewrite) {
      return input.hostUrl;
    }
    return formatUsbViteOrigin(usbTunnelHost);
  } catch {
    return input.hostUrl;
  }
};
