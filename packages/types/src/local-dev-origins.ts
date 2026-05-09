export const LOCAL_PUBLIC_API_PORT = '8787';
export const LOCAL_SUBDOMAIN_PROXY_PORT = '8788';
export const LOCAL_APP_VITE_PORT = '6173';
export const LOCAL_DESKTOP_VITE_PORT = '5174';
export const LOCAL_DESKTOP_RUNTIME_PORT = '49217';

export const LOCAL_APP_HOSTNAME = 'app.localhost';

export const isLoopbackHostname = (hostname: string): boolean => {
  const normalized = hostname.trim().toLowerCase();
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '0.0.0.0';
};

export const isLocalAppHostname = (hostname: string): boolean =>
  hostname.trim().toLowerCase() === LOCAL_APP_HOSTNAME;

const buildLocalHttpOrigin = (hostname: string, port: string): string =>
  `http://${hostname.trim()}:${port}`;

export const getLocalPublicApiOrigin = (hostname = 'localhost'): string =>
  buildLocalHttpOrigin(hostname, LOCAL_PUBLIC_API_PORT);

export const getLocalAppPublicOrigin = (hostname = LOCAL_APP_HOSTNAME): string =>
  buildLocalHttpOrigin(hostname, LOCAL_SUBDOMAIN_PROXY_PORT);

export const getLocalAppViteOrigin = (hostname = 'localhost'): string =>
  buildLocalHttpOrigin(hostname, LOCAL_APP_VITE_PORT);

export const getLocalDesktopViteOrigin = (hostname = 'localhost'): string =>
  buildLocalHttpOrigin(hostname, LOCAL_DESKTOP_VITE_PORT);

export const getLocalDesktopRuntimeOrigin = (hostname = '127.0.0.1'): string =>
  buildLocalHttpOrigin(hostname, LOCAL_DESKTOP_RUNTIME_PORT);

export const REMOTE_ACCESS_SESSION_SYNC_PATH = '/remote-access/api/session/sync';
