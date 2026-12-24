import type { IncomingHttpHeaders, IncomingMessage } from 'http';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

import {
  hasValidLocalAppAuthorization,
  hasValidLocalSdkHttpAuthorization,
  isAuthenticatedLocalSdkRequest,
  LOCAL_APP_AUTHORIZATION_HEADER,
  LOCAL_SDK_HTTP_AUTHORIZATION_HEADER,
} from '../services/sdk/local-sdk-authorization';

/**
 * Local routes require the app credential.
 *
 * Every local listener applies the same two steps. The guard keeps local listeners for
 * local callers: a loopback Host, no foreign Origin and no cross-site browser request.
 * The authorization step then requires a credential for every route, except the short list
 * below. A new route is therefore protected without being listed anywhere.
 */

export type LocalRequestRefusal = 'host_not_loopback' | 'foreign_origin' | 'cross_site_request';

// Sign-in providers redirect the user's browser here. The OAuth state is the check.
const BROWSER_OAUTH_PATHS = [
  /^\/(?:oauth|api)\/(?:google|facebook|microsoft|x)\/callback\/*$/i,
  /^\/user\/oauth\/[^/]+\/(?:authorize|callback)\/*$/i,
];
const HEALTH_PATH = /^\/health\/*$/i;

const headerValue = (value: string | string[] | undefined): string =>
  (Array.isArray(value) ? value[0] : value)?.trim() ?? '';

const isReadMethod = (method: string | undefined): boolean =>
  ['GET', 'HEAD'].includes((method || 'GET').toUpperCase());

const isLoopbackHostname = (hostname: string): boolean => {
  const name = hostname.toLowerCase();
  return name === 'localhost' || name === '127.0.0.1' || name === '[::1]' || name.endsWith('.localhost');
};

/** Accepts only `host` or `host:port`; anything else in the header is not a local host. */
const isLoopbackHostHeader = (host: string): boolean => {
  const match = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::\d{1,5})?$/i.exec(host);
  return Boolean(match && isLoopbackHostname(match[1]));
};

const parseOrigin = (origin: string): URL | null => {
  try { return new URL(origin); } catch { return null; }
};

export const isBrowserOauthRequest = (method: string | undefined, pathname: string): boolean =>
  isReadMethod(method) && BROWSER_OAUTH_PATHS.some(pattern => pattern.test(pathname));

// Browser OAuth redirects are document navigations too. Let the provider
// validate the pending state before any renderer code can start a new login.
export function shouldServeRendererDocument(
  { method, headers }: Pick<IncomingMessage, 'method' | 'headers'>,
  pathname: string
): boolean {
  return method === 'GET' &&
    headers['sec-fetch-dest'] === 'document' &&
    String(headers.accept || '').includes('text/html') &&
    !isBrowserOauthRequest(method, pathname) &&
    !pathname.endsWith('.html') &&
    !/^\/(?:api|mcp|remote-access|health|__aglit|proxy|assets)(?:\/|$)/.test(pathname);
}

/** A credential for reaching local routes. It does not by itself grant SDK operator powers. */
export const hasLocalApiCredential = (headers: IncomingHttpHeaders): boolean =>
  hasValidLocalAppAuthorization(headers) || hasValidLocalSdkHttpAuthorization(headers);

export function getLocalRequestRefusal(
  request: Pick<IncomingMessage, 'method' | 'headers'>,
  pathname: string,
  allowedOrigins: readonly string[] = []
): LocalRequestRefusal | null {
  const { headers } = request;
  if (!isLoopbackHostHeader(headerValue(headers.host))) return 'host_not_loopback';
  const origin = headerValue(headers.origin);
  let localOrigin = false;
  if (origin) {
    const parsed = parseOrigin(origin);
    localOrigin = allowedOrigins.includes(origin) ||
      Boolean(parsed && ['http:', 'https:'].includes(parsed.protocol) && isLoopbackHostname(parsed.hostname));
    // The remote access server forwards a verified viewer's request with its browser headers.
    if (!localOrigin && !hasValidLocalAppAuthorization(headers)) return 'foreign_origin';
  }
  if (headerValue(headers['sec-fetch-site']).toLowerCase() === 'cross-site' && !localOrigin &&
      !isBrowserOauthRequest(request.method, pathname) && !hasLocalApiCredential(headers)) {
    return 'cross_site_request';
  }
  return null;
}

const describeCaller = (headers: IncomingHttpHeaders): string => {
  if (headers.origin || headers['sec-fetch-site'] || headers['sec-fetch-mode'] === 'navigate') return 'browser';
  if (headers[LOCAL_APP_AUTHORIZATION_HEADER]) return 'app';
  if (headers[LOCAL_SDK_HTTP_AUTHORIZATION_HEADER] || headers['x-aglit-bridge-token']) return 'sdk';
  const agent = headerValue(headers['user-agent']).toLowerCase();
  if (/^(?:node|undici)/.test(agent)) return 'node';
  if (agent.startsWith('curl/')) return 'curl';
  return agent ? 'other' : 'unknown';
};

/** Records why a request was refused. Header values and the query are never logged. */
export function logLocalRequestRefusal(
  server: string,
  request: Pick<IncomingMessage, 'method' | 'headers'>,
  pathname: string,
  reason: string
): void {
  console.warn('[LocalAPI] Refused a request', {
    server,
    reason,
    method: request.method,
    path: pathname.slice(0, 300),
    caller: describeCaller(request.headers),
    credential: request.headers[LOCAL_APP_AUTHORIZATION_HEADER] ||
      request.headers[LOCAL_SDK_HTTP_AUTHORIZATION_HEADER] ||
      request.headers['x-aglit-bridge-token'] ? 'present' : 'missing',
  });
}

/** Mount first, before body parsing and CORS. */
export const createLocalRequestGuard = (server: string, allowedOrigins: readonly string[] = []): RequestHandler =>
  (req: Request, res: Response, next: NextFunction): void => {
    const refusal = getLocalRequestRefusal(req, req.path, allowedOrigins);
    if (!refusal) { next(); return; }
    logLocalRequestRefusal(server, req, req.path, refusal);
    res.status(403).json({ error: refusal });
  };

/**
 * Mount after runtimeApiAuthorization and before any router. `publicUi` serves only bundled
 * interface files; without a credential a read goes there and never to an API handler.
 */
export const createLocalApiAuthorization = (
  server: string,
  publicUi?: () => RequestHandler | null
): RequestHandler => (req: Request, res: Response, next: NextFunction): void => {
  const method = req.method.toUpperCase();
  if (isAuthenticatedLocalSdkRequest(req) || (isReadMethod(method) && HEALTH_PATH.test(req.path)) ||
      isBrowserOauthRequest(method, req.path) || hasLocalApiCredential(req.headers)) {
    // Only a presence check. Do not mark the request: handlers that grant SDK operator powers
    // keep relying on runtimeApiAuthorization's scoped admission for declared routes.
    next();
    return;
  }
  const refuse = (error?: unknown): void => {
    if (error) { next(error); return; }
    logLocalRequestRefusal(server, req, req.path, 'credential_required');
    res.status(401).json({ error: 'local_sdk_unauthorized' });
  };
  const ui = isReadMethod(method) ? publicUi?.() : null;
  if (ui) { void ui(req, res, refuse); return; }
  refuse();
};
