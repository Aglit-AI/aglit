import type { Request, Response, NextFunction } from 'express';

/** Native profile composition sets this marker. Request fields never select runtime authority. */
export const isCustomerVmOnlyHost = () => process.env.AGLIT_CUSTOMER_VM_ONLY_HOST === '1';

const authRoutes = new Set([
  '/oauth/user', '/oauth/users/me', '/oauth/logout', '/oauth/users/refresh-token',
  ...['google', 'apple', 'facebook', 'microsoft', 'x'].flatMap(provider =>
    [`/oauth/${provider}/auth-url`, `/oauth/${provider}/callback`]),
  '/oauth/apple/poll',
]);
const readRoutes = new Set([
  '/health', '/api/health', '/local-host-shell/metadata', '/local-model-accounts',
  '/', '/setup/local-employee', '/login', '/auth', '/auth/sign-in', '/auth/callback', '/oauth/callback',
  '/favicon.ico', '/favicon.svg', '/manifest.webmanifest',
]);

/** Closed host setup surface. Local terminal, desktop, browser, file and chat routes are excluded. */
export function canUseCustomerVmHostRoute(method: string, rawPath: string): boolean {
  if (!isCustomerVmOnlyHost()) return true;
  if (typeof rawPath !== 'string' || rawPath.length > 8192) return false;
  const path = rawPath.split('?')[0];
  if (!path.startsWith('/') || path.includes('\\') || path.includes('%') || path.includes('..')) return false;
  if (authRoutes.has(path)) return ['GET', 'POST'].includes(method);
  if (method === 'OPTIONS') return readRoutes.has(path) || authRoutes.has(path);
  if (method !== 'GET') return false;
  return readRoutes.has(path) || /^\/(assets|fonts|images|icons)\/[A-Za-z0-9_./-]+\.(js|css|woff2?|ttf|png|jpe?g|svg|ico|webp)$/.test(path);
}

export function customerVmHostHttpBoundary(req: Request, res: Response, next: NextFunction) {
  if (!canUseCustomerVmHostRoute(req.method, req.path)) {
    res.status(403).json({ error: 'customer_host_vm_only', message: 'Run employee chats and computer tools inside your VM.' });
    return;
  }
  next();
}
