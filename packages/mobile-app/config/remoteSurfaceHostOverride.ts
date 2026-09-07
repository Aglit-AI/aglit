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
  keepPublicSurface?: boolean;
}): string => {
  const trimmedHostUrl = input.hostUrl.trim();
  if (input.keepPublicSurface) {
    return (trimmedHostUrl || 'https://app.aglit.ai').replace(/\/+$/, '');
  }
  if (!trimmedHostUrl) {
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

const USB_DEVELOPER_TUNNEL_VITE_PORT = '16173';

const isWkWebViewUnsafeUsbHost = (usbTunnelHost: string): boolean => {
  const host = usbTunnelHost.replace(/^\[/, '').replace(/\]$/, '');
  // WKWebView fails USB NCM link-local addresses with NSURLError -1003/-1004.
  return host.startsWith('169.254.');
};

const formatUsbViteOrigin = (usbTunnelHost: string): string => {
  const host = usbTunnelHost.replace(/^\[/, '').replace(/\]$/, '');
  // Physical iOS loads the local app Vite surface, not desktop Vite on 5174.
  // USB developer-tunnel IPv6 is proxied on 16173; unicast IPv4 uses 6173.
  if (host.includes(':')) {
    return 'http://[' + host + ']:' + USB_DEVELOPER_TUNNEL_VITE_PORT;
  }
  return 'http://' + host + ':6173';
};

export const resolveMetroUsbViteOrigin = (scriptURL?: string | null): string | null => {
  if (!scriptURL) {
    return null;
  }
  try {
    const metro = new URL(scriptURL);
    if (!metro.hostname) {
      return null;
    }
    metro.port = USB_DEVELOPER_TUNNEL_VITE_PORT;
    metro.pathname = '/';
    metro.search = '';
    metro.hash = '';
    return metro.origin.replace(/\/+$/, '');
  } catch {
    return null;
  }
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
  if (!usbTunnelHost || isWkWebViewUnsafeUsbHost(usbTunnelHost)) {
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
