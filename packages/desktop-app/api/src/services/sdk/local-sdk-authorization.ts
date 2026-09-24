import crypto from 'crypto';
import fs from 'fs';
import type { IncomingHttpHeaders } from 'http';
import { resolveLocalSdkConfigPath as resolveSdkConfigPath } from '@aglit-ai/sdk';

// Request objects are marked only by the credential-validating middleware.
const authenticatedRequests = new WeakSet<object>();
export const markAuthenticatedLocalSdkRequest = (request: object): void => {
  authenticatedRequests.add(request);
};
export const isAuthenticatedLocalSdkRequest = (request: object): boolean =>
  authenticatedRequests.has(request);

export const LOCAL_SDK_HTTP_AUTHORIZATION_HEADER = 'x-aglit-sdk-authorization';

export const resolveLocalSdkConfigPath = (): string =>
  resolveSdkConfigPath(process.env.AGLIT_API_SDK_IPC_CONFIG_PATH?.trim());

export const readLocalSdkAuthorizationToken = (): string | null => {
  try {
    const parsed = JSON.parse(fs.readFileSync(resolveLocalSdkConfigPath(), 'utf8')) as {
      token?: unknown;
    };
    return typeof parsed.token === 'string' && parsed.token.trim() ? parsed.token.trim() : null;
  } catch {
    return null;
  }
};

export const hasValidLocalSdkHttpAuthorization = (headers: IncomingHttpHeaders): boolean => {
  const raw = headers[LOCAL_SDK_HTTP_AUTHORIZATION_HEADER];
  const provided = (Array.isArray(raw) ? raw[0] : raw)?.trim() ?? '';
  const expected = readLocalSdkAuthorizationToken();
  if (!provided || !expected) return false;
  const providedBuffer = Buffer.from(provided, 'utf8');
  const expectedBuffer = Buffer.from(expected, 'utf8');
  return (
    providedBuffer.length === expectedBuffer.length &&
    crypto.timingSafeEqual(providedBuffer, expectedBuffer)
  );
};

export const getLocalSdkAuthorizationHeaders = (): Record<string, string> => {
  const token = readLocalSdkAuthorizationToken();
  if (!token) throw new Error('Local SDK authorization is unavailable');
  return { [LOCAL_SDK_HTTP_AUTHORIZATION_HEADER]: token };
};
