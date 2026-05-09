/**
 * Push Notification Router
 *
 * Provides OAuth-authenticated endpoints for managing push notification devices:
 * - Register a device for push notifications
 * - Unregister a device
 * - List registered devices
 * - Revoke a device
 *
 * This router is mounted on the main API server and exposed via user-level
 * Cloudflare tunnels for mobile app access.
 *
 * All endpoints require:
 * 1. OAuth authentication (Cloudflare Worker header)
 * 2. Email verification (OAuth email must match desktop app owner)
 */

import { Request, Response, NextFunction, RequestHandler } from 'express';
import { createHash } from 'crypto';
import type { DeviceRegistrationRequest } from '@aglit-ai/types';
import { UserInformationService } from '../services/user/user-information-service';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { PushNotificationService } from '../services/remote/push-notification-service';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { standardRateLimit } from '../middleware/rate-limit-middleware';
import {
  OAuthStorageHelper,
  UnifiedOAuthStorage,
  UserOAuthSession,
} from '../services/core/oauth-storage-schema';
import { getRemoteInfraConfig } from '../config/remote-config';
import { verifyRemoteWorkerIdentity } from '../utils/remote-worker-identity.js';
import { PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER } from './remote-access-public-auth.js';

const getSignedRemoteUserTokenHash = (
  headers: Record<string, unknown>
): string | null => {
  const userToken =
    typeof headers['x-aglit-user-token'] === 'string' ? headers['x-aglit-user-token'].trim() : '';
  if (!userToken) {
    return null;
  }
  return createHash('sha256').update(userToken, 'utf8').digest('base64url');
};

const USER_CHAT_ENABLED = getRemoteInfraConfig().features.userChatEnabled;

interface CloudflareAuthenticatedRequest extends Request {
  userEmail?: string;
}

/**
 * Dependencies for push notification router
 */
export interface PushNotificationRouterDependencies {
  userService: UserInformationService;
  storageManager: FileStorageManager;
  pushNotificationService: PushNotificationService;
}

/**
 * Create push notification router with OAuth-secured endpoints
 */
export function createPushNotificationRouter(
  deps: PushNotificationRouterDependencies,
  config?: BaseRouterConfig
) {
  const { userService, storageManager, pushNotificationService } = deps;

  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'me/push',
    enableCSRF: false, // Disable CSRF for external OAuth access
  });

  if (!USER_CHAT_ENABLED) {
    const disabledRouter = baseRouter.getRawRouter();
    disabledRouter.use((_req, res) =>
      res.status(503).json({
        error: 'push_notifications_disabled',
        message: 'Push notifications are disabled by configuration',
      })
    );
    return disabledRouter;
  }

  const router = baseRouter.getRawRouter();

  // Rate limit middleware
  const rateLimitMiddleware: RequestHandler = standardRateLimit;

  // Authentication middleware
  const requireCloudflareIdentity: RequestHandler = (
    req: Request,
    res: Response,
    next: NextFunction
  ) => {
    const headerValue =
      (req.headers[PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER] as string | undefined) ??
      (req.headers['cf-access-authenticated-user-email'] as string | undefined) ??
      (req.headers['x-cloudflare-oauth-email'] as string | undefined);

    const email = headerValue?.trim();

    if (!email) {
      console.warn(
        '🚫 [PushNotificationRouter] Missing Cloudflare authenticated user email header'
      );
      res.status(401).json({
        success: false,
        error: 'Unauthorized: missing Cloudflare authentication headers',
      });
      return;
    }

    const workerIdentityVerification = verifyRemoteWorkerIdentity(req, {
      email: email.toLowerCase(),
      userId: null,
      authMode: 'email',
      userTokenHash: getSignedRemoteUserTokenHash(req.headers as Record<string, unknown>),
    });
    if (!workerIdentityVerification.ok) {
      const status =
        workerIdentityVerification.code === 'REMOTE_WORKER_IDENTITY_CONFIG_MISSING'
          ? 503
          : workerIdentityVerification.code === 'REMOTE_WORKER_IDENTITY_EXPIRED' ||
              workerIdentityVerification.code === 'REMOTE_WORKER_IDENTITY_REPLAYED'
            ? 401
            : 403;
      res.status(status).json({
        success: false,
        error: workerIdentityVerification.message,
        code: workerIdentityVerification.code,
      });
      return;
    }

    (req as CloudflareAuthenticatedRequest).userEmail = email;
    next();
  };

  // Helper to get current user email from OAuth
  const getCurrentUserEmail = async (): Promise<string | null> => {
    try {
      const unifiedStorage = await storageManager.get<UnifiedOAuthStorage>(
        OAuthStorageHelper.STORAGE_KEY,
        'sessions'
      );

      if (!unifiedStorage || !unifiedStorage.userSessions) {
        return null;
      }

      const sessions = Object.values(unifiedStorage.userSessions) as UserOAuthSession[];
      const activeSession = sessions.find(s => s.session.isActive);

      return activeSession?.user.email || null;
    } catch (error) {
      console.error('❌ [PushNotificationRouter] Failed to get current user email:', error);
      return null;
    }
  };

  // Verify Anywhere Access is enabled
  const ensureAnywhereAccessEnabled = async (
    targetEmail: string | undefined,
    res: Response
  ): Promise<boolean> => {
    if (!targetEmail) {
      res.status(401).json({
        success: false,
        error: 'Unauthorized: missing authenticated email',
      });
      return false;
    }

    try {
      const lookup = await userService.getUserByEmailWithAnywhereAccess(targetEmail);
      const user = lookup?.user ?? null;
      const hasAnywhereAccess = lookup?.hasAnywhereAccess === true;

      if (!user) {
        console.error(
          `❌ [PushNotificationRouter] No matching user record for authenticated email ${targetEmail}`
        );
        res.status(403).json({
          success: false,
          error: 'Forbidden: authenticated user not recognized by desktop app',
        });
        return false;
      }

      if (!hasAnywhereAccess) {
        console.warn(
          `🚫 [PushNotificationRouter] Anywhere Access disabled for ${targetEmail}; blocking request`
        );
        res.status(403).json({
          success: false,
          error: 'Anywhere Access is disabled for this account. Enable it from the desktop app.',
        });
        return false;
      }

      return true;
    } catch (error: any) {
      console.error(
        `❌ [PushNotificationRouter] Failed to verify anywhere access for ${targetEmail}:`,
        error
      );
      res.status(500).json({
        success: false,
        error: error?.message || 'Failed to verify Anywhere Access setting',
      });
      return false;
    }
  };

  // Validate request email matches desktop owner
  const validateUserEmail = async (cloudflareEmail: string, res: Response): Promise<boolean> => {
    const currentUserEmail = await getCurrentUserEmail();
    if (currentUserEmail && currentUserEmail !== cloudflareEmail) {
      console.error(
        `❌ [Security] OAuth email ${cloudflareEmail} does not match desktop app owner ${currentUserEmail}`
      );
      res.status(403).json({
        success: false,
        error: 'Forbidden: authenticated email does not match desktop app owner',
      });
      return false;
    }
    return true;
  };

  /**
   * POST /me/push/devices
   * Register a device for push notifications
   */
  const registerDeviceHandler: RequestHandler = async (req, res) => {
    const cloudflareReq = req as CloudflareAuthenticatedRequest;
    try {
      console.log(
        `🔔 [PushNotificationRouter] Registering device for user: ${cloudflareReq.userEmail}`
      );

      if (!(await validateUserEmail(cloudflareReq.userEmail!, res))) return;
      if (!(await ensureAnywhereAccessEnabled(cloudflareReq.userEmail, res))) return;

      const registrationRequest = req.body as DeviceRegistrationRequest;

      // Validate required fields
      if (!registrationRequest.pushToken) {
        return res.status(400).json({
          success: false,
          error: 'pushToken is required',
        });
      }

      if (!registrationRequest.platform) {
        return res.status(400).json({
          success: false,
          error: 'platform is required (ios, android, or web)',
        });
      }

      if (!registrationRequest.deviceLabel) {
        return res.status(400).json({
          success: false,
          error: 'deviceLabel is required',
        });
      }

      const result = await pushNotificationService.registerDevice(
        cloudflareReq.userEmail!,
        registrationRequest
      );

      if (result.success) {
        res.status(201).json(result);
      } else {
        res.status(400).json(result);
      }
    } catch (error: any) {
      console.error('❌ [PushNotificationRouter] Failed to register device:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to register device',
      });
    }
  };

  /**
   * DELETE /me/push/devices/:deviceId
   * Unregister a device
   */
  const unregisterDeviceHandler: RequestHandler = async (req, res) => {
    const cloudflareReq = req as CloudflareAuthenticatedRequest;
    try {
      const { deviceId } = req.params;

      console.log(
        `🔔 [PushNotificationRouter] Unregistering device ${deviceId} for user: ${cloudflareReq.userEmail}`
      );

      if (!(await validateUserEmail(cloudflareReq.userEmail!, res))) return;
      if (!(await ensureAnywhereAccessEnabled(cloudflareReq.userEmail, res))) return;

      const result = await pushNotificationService.unregisterDevice(
        cloudflareReq.userEmail!,
        deviceId
      );

      if (result.success) {
        res.json(result);
      } else if (result.error === 'Device not found') {
        res.status(404).json(result);
      } else if (result.error === 'Unauthorized') {
        res.status(403).json(result);
      } else {
        res.status(400).json(result);
      }
    } catch (error: any) {
      console.error('❌ [PushNotificationRouter] Failed to unregister device:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to unregister device',
      });
    }
  };

  /**
   * GET /me/push/devices
   * List all registered devices for the authenticated user
   */
  const listDevicesHandler: RequestHandler = async (req, res) => {
    const cloudflareReq = req as CloudflareAuthenticatedRequest;
    try {
      console.log(
        `🔔 [PushNotificationRouter] Listing devices for user: ${cloudflareReq.userEmail}`
      );

      if (!(await validateUserEmail(cloudflareReq.userEmail!, res))) return;
      if (!(await ensureAnywhereAccessEnabled(cloudflareReq.userEmail, res))) return;

      const devices = await pushNotificationService.getUserDevices(cloudflareReq.userEmail!);

      res.json({
        success: true,
        devices,
        userEmail: cloudflareReq.userEmail,
      });
    } catch (error: any) {
      console.error('❌ [PushNotificationRouter] Failed to list devices:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to list devices',
      });
    }
  };

  /**
   * POST /me/push/devices/:deviceId/revoke
   * Revoke a device (soft delete - marks as revoked)
   */
  const revokeDeviceHandler: RequestHandler = async (req, res) => {
    const cloudflareReq = req as CloudflareAuthenticatedRequest;
    try {
      const { deviceId } = req.params;

      console.log(
        `🔔 [PushNotificationRouter] Revoking device ${deviceId} for user: ${cloudflareReq.userEmail}`
      );

      if (!(await validateUserEmail(cloudflareReq.userEmail!, res))) return;
      if (!(await ensureAnywhereAccessEnabled(cloudflareReq.userEmail, res))) return;

      const result = await pushNotificationService.revokeDevice(cloudflareReq.userEmail!, deviceId);

      if (result.success) {
        res.json(result);
      } else if (result.error === 'Device not found') {
        res.status(404).json(result);
      } else if (result.error === 'Unauthorized') {
        res.status(403).json(result);
      } else {
        res.status(400).json(result);
      }
    } catch (error: any) {
      console.error('❌ [PushNotificationRouter] Failed to revoke device:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to revoke device',
      });
    }
  };

  /**
   * GET /me/push/health
   * Health check endpoint
   */
  const healthCheckHandler: RequestHandler = (_req, res) => {
    res.json({
      success: true,
      service: 'push-notifications',
      status: 'healthy',
      timestamp: new Date().toISOString(),
    });
  };

  // Register routes
  router.post('/devices', rateLimitMiddleware, requireCloudflareIdentity, registerDeviceHandler);
  router.delete(
    '/devices/:deviceId',
    rateLimitMiddleware,
    requireCloudflareIdentity,
    unregisterDeviceHandler
  );
  router.get('/devices', rateLimitMiddleware, requireCloudflareIdentity, listDevicesHandler);
  router.post(
    '/devices/:deviceId/revoke',
    rateLimitMiddleware,
    requireCloudflareIdentity,
    revokeDeviceHandler
  );
  router.get('/health', rateLimitMiddleware, healthCheckHandler);

  // 404 handler
  baseRouter.add404Handler();

  return router;
}
