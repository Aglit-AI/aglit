import type { components as PublicApiComponents } from '@aglit-ai/types/generated/public-api-types';
/**
 * OAuth Authentication Middleware
 *
 * Authenticates public API requests using OAuth access tokens from the Authorization header.
 * Validates tokens, handles auto-refresh, and attaches user session to the request.
 */

import { Request, Response, NextFunction } from 'express';
import { FileStorageManager } from '../services/core/file-storage-manager';
import {
  OAuthStorageHelper,
  UnifiedOAuthStorage,
  UserOAuthSession,
} from '../services/core/oauth-storage-schema';
import {
  accountSessionRefreshHeaders,
  applyAccountSessionRenewal,
  createDesktopPublicApiClient,
  normalizePublicApiRefreshProvider,
} from '../utils/public-api-client';
import { verifyRemoteWorkerEmailIdentity } from '../utils/remote-worker-identity';
import { PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER } from '../utils/remote-auth-headers';

/**
 * Extended request interface with authenticated user session
 */
export interface AuthenticatedRequest extends Request {
  userSession?: UserOAuthSession;
  userId?: string;
  userEmail?: string;
}

/**
 * OAuth authentication middleware configuration
 */
export interface OAuthAuthConfig {
  /**
   * Storage manager for accessing OAuth sessions
   */
  storageManager: FileStorageManager;

  /**
   * Allow requests without authentication (optional auth)
   */
  optional?: boolean;

  /**
   * Auto-refresh expired tokens (default: true)
   */
  autoRefresh?: boolean;
}

type RefreshTokenResult =
  | { kind: 'success'; session: UserOAuthSession }
  | { kind: 'invalid'; status: number; message: string }
  | { kind: 'transient'; status?: number; message: string };

const deactivateOAuthSession = (session: UserOAuthSession): UserOAuthSession => ({
  ...session,
  tokens: {
    ...session.tokens,
    refreshToken: undefined,
  },
  session: {
    ...session.session,
    isActive: false,
    lastActivity: new Date().toISOString(),
  },
});

/**
 * Create OAuth authentication middleware
 *
 * @param config OAuth authentication configuration
 * @returns Express middleware function
 */
export function createOAuthAuthMiddleware(config: OAuthAuthConfig) {
  const { storageManager, optional = false, autoRefresh = true } = config;

  return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      // Check if request comes from the public worker with a signed email assertion.
      const remoteUserEmail =
        (req.headers[PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER] as string | undefined)?.trim() ||
        undefined;

      if (remoteUserEmail) {
        const workerIdentityVerification = verifyRemoteWorkerEmailIdentity(
          req,
          remoteUserEmail.toLowerCase()
        );
        if (!workerIdentityVerification.ok) {
          const status =
            workerIdentityVerification.code === 'REMOTE_WORKER_IDENTITY_CONFIG_MISSING'
              ? 503
              : workerIdentityVerification.code === 'REMOTE_WORKER_IDENTITY_EXPIRED' ||
                  workerIdentityVerification.code === 'REMOTE_WORKER_IDENTITY_REPLAYED'
                ? 401
                : 403;
          return res.status(status).json({
            error: status === 503 ? 'Service Unavailable' : 'Unauthorized',
            message: workerIdentityVerification.message,
            code: workerIdentityVerification.code,
          });
        }

        req.userEmail = workerIdentityVerification.claims.email;
        return next();
      }

      // Extract bearer token from Authorization header
      const authHeader = req.headers.authorization;

      if (!authHeader) {
        if (optional) {
          return next();
        }
        return res.status(401).json({
          error: 'Unauthorized',
          message: 'Missing Authorization header',
        });
      }

      // Validate Bearer token format
      const parts = authHeader.split(' ');
      if (parts.length !== 2 || parts[0] !== 'Bearer') {
        return res.status(401).json({
          error: 'Unauthorized',
          message: 'Invalid Authorization header format. Expected: Bearer <token>',
        });
      }

      const accessToken = parts[1];

      if (!accessToken) {
        return res.status(401).json({
          error: 'Unauthorized',
          message: 'Missing access token',
        });
      }

      // Load unified OAuth storage
      const unifiedStorage = await storageManager.get<UnifiedOAuthStorage>(
        OAuthStorageHelper.STORAGE_KEY,
        'sessions'
      );

      if (!unifiedStorage || !unifiedStorage.userSessions) {
        console.warn('⚠️ [OAuthAuth] No OAuth storage found');
        return res.status(401).json({
          error: 'Unauthorized',
          message: 'No active sessions found',
        });
      }

      // Find session with matching access token
      let matchingSession: UserOAuthSession | null = null;
      for (const session of Object.values(unifiedStorage.userSessions)) {
        if (session.tokens.accessToken === accessToken && session.session.isActive) {
          matchingSession = session;
          break;
        }
      }

      if (!matchingSession) {
        console.warn('⚠️ [OAuthAuth] Access token not found in any session');
        return res.status(401).json({
          error: 'Unauthorized',
          message: 'Invalid or expired access token',
        });
      }

      // Check if token is expired
      const now = new Date();
      const tokenExpiry = new Date(matchingSession.tokens.expiresAt);

      if (tokenExpiry <= now) {
        if (autoRefresh && matchingSession.tokens.refreshToken) {
          console.log('🔄 [OAuthAuth] Token expired, attempting refresh...');

          try {
            const refreshResult = await refreshTokenViaCloudflare(
              matchingSession,
              storageManager,
              unifiedStorage
            );

            if (refreshResult.kind === 'success') {
              matchingSession = refreshResult.session;
              console.log('✅ [OAuthAuth] Token refreshed successfully');
            } else if (refreshResult.kind === 'invalid') {
              const deactivatedSession = deactivateOAuthSession(matchingSession);
              const updatedStorage = OAuthStorageHelper.addSession(
                unifiedStorage,
                deactivatedSession
              );
              await storageManager.put(OAuthStorageHelper.STORAGE_KEY, 'sessions', updatedStorage);
              console.warn('⚠️ [OAuthAuth] Refresh token is invalid, re-authentication required', {
                status: refreshResult.status,
                message: refreshResult.message,
              });
              return res.status(401).json({
                error: 'Unauthorized',
                message: 'Token expired and refresh failed. Please re-authenticate.',
              });
            } else {
              console.warn('⚠️ [OAuthAuth] Transient token refresh failure', {
                status: refreshResult.status ?? null,
                message: refreshResult.message,
              });
              res.setHeader('Retry-After', '10');
              return res.status(503).json({
                error: 'AuthRefreshUnavailable',
                message: 'Token refresh temporarily unavailable. Please retry.',
                retryable: true,
              });
            }
          } catch (refreshError) {
            console.error('❌ [OAuthAuth] Token refresh error:', refreshError);
            return res.status(401).json({
              error: 'Unauthorized',
              message: 'Token expired and refresh failed',
            });
          }
        } else {
          return res.status(401).json({
            error: 'Unauthorized',
            message: 'Access token expired. Please re-authenticate.',
          });
        }
      }

      // Attach user session to request
      req.userSession = matchingSession;
      req.userId = matchingSession.user.id;
      req.userEmail = matchingSession.user.email;

      console.log(`✅ [OAuthAuth] Authenticated user: ${matchingSession.user.email}`);

      next();
    } catch (error) {
      console.error('❌ [OAuthAuth] Middleware error:', error);
      res.status(500).json({
        error: 'Internal Server Error',
        message: 'Authentication failed',
      });
    }
  };
}

/**
 * Refresh token via Cloudflare Worker public API
 */
async function refreshTokenViaCloudflare(
  session: UserOAuthSession,
  storageManager: FileStorageManager,
  storage: UnifiedOAuthStorage
): Promise<RefreshTokenResult> {
  try {
    const refreshToken = session.tokens.refreshToken;
    if (!refreshToken) {
      return {
        kind: 'invalid',
        status: 401,
        message: 'Missing refresh token',
      };
    }

    const refreshResponse = await createDesktopPublicApiClient().request(
      '/users/refresh-token',
      {
        refreshToken,
        userEmail: session.user.email,
        provider: normalizePublicApiRefreshProvider(session.user.provider),
      },
      {
        signal: AbortSignal.timeout(10000),
        headers: accountSessionRefreshHeaders(session),
      }
    );

    if (!refreshResponse.ok) {
      const responseBody = await refreshResponse.text();
      const message =
        responseBody.trim() || `Token refresh failed with status ${refreshResponse.status}`;
      console.error('❌ [OAuthAuth] Token refresh failed:', refreshResponse.status, message);

      if (refreshResponse.status === 400 || refreshResponse.status === 401) {
        return { kind: 'invalid', status: refreshResponse.status, message };
      }

      return { kind: 'transient', status: refreshResponse.status, message };
    }

    const tokenData = (await refreshResponse.json()) as PublicApiComponents['schemas']['PublicApiRefreshTokenResponse'];

    if (typeof tokenData.accessToken !== 'string' || !tokenData.accessToken.trim()) {
      console.error('❌ [OAuthAuth] No access token in refresh response');
      return {
        kind: 'transient',
        message: 'Refresh response was missing access token',
      };
    }

    // Update session with new tokens
    const updatedSession: UserOAuthSession = {
      ...session,
      tokens: {
        ...session.tokens,
        accessToken: tokenData.accessToken,
        refreshToken: tokenData.refreshToken || session.tokens.refreshToken,
        expiresAt: new Date(Date.now() + (tokenData.expiresIn || 3600) * 1000).toISOString(),
      },
      session: {
        ...session.session,
        lastActivity: new Date().toISOString(),
      },
    };

    // Persist updated session
    Object.assign(updatedSession, applyAccountSessionRenewal(updatedSession, tokenData));
    const updatedStorage = OAuthStorageHelper.addSession(storage, updatedSession);
    await storageManager.put(OAuthStorageHelper.STORAGE_KEY, 'sessions', updatedStorage);

    return { kind: 'success', session: updatedSession };
  } catch (error) {
    console.error('❌ [OAuthAuth] Error refreshing token:', error);
    return {
      kind: 'transient',
      message: error instanceof Error ? error.message : 'Token refresh request failed',
    };
  }
}

/**
 * Convenience middleware creator with default config
 * Uses injected storage manager from DI container
 */
export function oauthAuth(storageManager: FileStorageManager, optional = false) {
  return createOAuthAuthMiddleware({
    storageManager,
    optional,
    autoRefresh: true,
  });
}
