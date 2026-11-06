/**
 * Remote Camera Subrouter
 *
 * Shared routes for remote camera capture functionality.
 * Used by both public and user remote access routers.
 */
import { Response, Router, RequestHandler } from 'express';
import { container } from 'tsyringe';
import multer from 'multer';
import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs';
import { Buffer } from 'buffer';
import { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import { RemoteCameraService } from '../services/core/camera/remote-camera-service';

// Multer config for camera frame uploads
const uploadDir = path.join(os.tmpdir(), 'aglit-remote-camera');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const remoteCameraUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024, // 5MB max frame size
    files: 1,
  },
});

const getRemoteCameraService = () => container.resolve(RemoteCameraService);

export interface RemoteCameraSubrouterOptions {
  /**
   * Security middleware to apply to routes
   */
  securityMiddleware: RequestHandler | RequestHandler[];

  /**
   * Optional crypto middleware for encrypted payloads (used by public routes)
   */
  cryptoMiddleware?: RequestHandler;

  /**
   * Function to validate session ownership (used by public routes)
   * Returns true if owner is valid, false otherwise (and sends error response)
   */
  validateSessionOwner?: (req: RemoteAccessRequest, res: Response, sessionId: string) => boolean;

  /**
   * Log prefix for debug messages
   */
  logPrefix: string;

  /**
   * Function to extract agent ID from request (different in public vs user context)
   */
  getEmployeeId: (req: RemoteAccessRequest) => string | undefined;
}

/**
 * Creates remote camera routes and adds them to the provided router
 */
export function addRemoteCameraRoutes(router: Router, options: RemoteCameraSubrouterOptions): void {
  const { securityMiddleware, cryptoMiddleware, validateSessionOwner, logPrefix, getEmployeeId } =
    options;

  // Build middleware chain
  const startStopMiddleware: RequestHandler[] = Array.isArray(securityMiddleware)
    ? [...securityMiddleware]
    : [securityMiddleware];
  if (cryptoMiddleware) {
    startStopMiddleware.push(cryptoMiddleware);
  }

  const framesMiddleware: RequestHandler[] = Array.isArray(securityMiddleware)
    ? [...securityMiddleware]
    : [securityMiddleware];
  framesMiddleware.push(remoteCameraUpload.single('frame'));
  if (cryptoMiddleware) {
    // For JSON uploads, decrypt/verify after body parsing and multer pass-through.
    framesMiddleware.push(cryptoMiddleware);
  }

  // Start remote camera - client confirms camera access was granted
  router.post(
    '/chats/:sessionId/remote-camera/start',
    ...startStopMiddleware,
    async (req: RemoteAccessRequest, res: Response) => {
      try {
        const { sessionId } = req.params ?? {};
        const employeeId = getEmployeeId(req);

        if (!employeeId) {
          return res.status(400).json({ success: false, error: 'Agent ID is required' });
        }

        if (!sessionId) {
          return res.status(400).json({ success: false, error: 'Session ID is required' });
        }

        if (validateSessionOwner && !validateSessionOwner(req, res, sessionId)) {
          return;
        }

        const { streamId, deviceLabel, fps, width, height } = req.body ?? {};

        if (!streamId) {
          return res.status(400).json({ success: false, error: 'streamId is required' });
        }

        const remoteCameraService = getRemoteCameraService();
        const stream = await remoteCameraService.confirmStreamStarted({
          streamId,
          deviceLabel,
          fps,
          width,
          height,
        });

        if (!stream) {
          return res.status(404).json({
            success: false,
            error: 'Stream not found. The remote camera request may have expired.',
          });
        }

        console.log(
          `📷 [${logPrefix}] Remote camera started: ${streamId} for session ${sessionId}`
        );
        res.json({ success: true, streamId: stream.streamId });
      } catch (error: any) {
        console.error(`❌ [${logPrefix}] Failed to start remote camera:`, error);
        res.status(500).json({
          success: false,
          error: error?.message || 'Failed to start remote camera',
        });
      }
    }
  );

  // Upload remote camera frame - supports both multipart/form-data and JSON with base64
  router.post(
    '/chats/:sessionId/remote-camera/frames',
    ...framesMiddleware,
    async (req: RemoteAccessRequest, res: Response) => {
      try {
        const { sessionId } = req.params ?? {};
        const employeeId = getEmployeeId(req);

        if (!employeeId) {
          return res.status(400).json({ success: false, error: 'Agent ID is required' });
        }

        if (!sessionId) {
          return res.status(400).json({ success: false, error: 'Session ID is required' });
        }

        // Note: We skip session owner validation for frames to reduce latency
        // The streamId itself acts as authentication since it was generated server-side

        let streamId: string | undefined;
        let frameData: Buffer | undefined;
        let timestamp: number | undefined;
        let width: number | undefined;
        let height: number | undefined;

        // Handle multipart/form-data
        if (req.file) {
          streamId = req.body?.streamId;
          frameData = req.file.buffer;
          timestamp = req.body?.timestamp ? parseInt(req.body.timestamp, 10) : undefined;
          width = req.body?.width ? parseInt(req.body.width, 10) : undefined;
          height = req.body?.height ? parseInt(req.body.height, 10) : undefined;
        }
        // Handle JSON with base64-encoded frame
        else if (req.body?.frame && typeof req.body.frame === 'string') {
          streamId = req.body.streamId;
          // Handle data URL format (data:image/jpeg;base64,...)
          let base64Data = req.body.frame;
          if (base64Data.startsWith('data:')) {
            const commaIndex = base64Data.indexOf(',');
            if (commaIndex > 0) {
              base64Data = base64Data.substring(commaIndex + 1);
            }
          }
          try {
            frameData = Buffer.from(base64Data, 'base64');
          } catch {
            return res.status(400).json({ success: false, error: 'Invalid base64 frame data' });
          }
          timestamp = req.body.timestamp;
          width = req.body.width;
          height = req.body.height;
        }

        if (!streamId) {
          return res.status(400).json({ success: false, error: 'streamId is required' });
        }

        if (!frameData || frameData.length === 0) {
          return res.status(400).json({ success: false, error: 'frame data is required' });
        }

        const remoteCameraService = getRemoteCameraService();
        const result = await remoteCameraService.processFrame(
          streamId,
          frameData,
          timestamp,
          width,
          height
        );

        if (!result.success) {
          const statusCode = result.error?.includes('too large') ? 413 : 400;
          return res.status(statusCode).json({ success: false, error: result.error });
        }

        res.json({ success: true, frameId: result.frameId });
      } catch (error: any) {
        console.error(`❌ [${logPrefix}] Failed to process remote camera frame:`, error);
        res.status(500).json({
          success: false,
          error: error?.message || 'Failed to process frame',
        });
      }
    }
  );

  // Stop remote camera
  router.post(
    '/chats/:sessionId/remote-camera/stop',
    ...startStopMiddleware,
    async (req: RemoteAccessRequest, res: Response) => {
      try {
        const { sessionId } = req.params ?? {};
        const employeeId = getEmployeeId(req);

        if (!employeeId) {
          return res.status(400).json({ success: false, error: 'Agent ID is required' });
        }

        if (!sessionId) {
          return res.status(400).json({ success: false, error: 'Session ID is required' });
        }

        if (validateSessionOwner && !validateSessionOwner(req, res, sessionId)) {
          return;
        }

        const { streamId, reason } = req.body ?? {};

        if (!streamId) {
          return res.status(400).json({ success: false, error: 'streamId is required' });
        }

        const remoteCameraService = getRemoteCameraService();
        const stopped = await remoteCameraService.stopStream(streamId, reason || 'user_stopped');

        console.log(
          `📷 [${logPrefix}] Remote camera stopped: ${streamId} (reason: ${reason || 'user_stopped'})`
        );
        res.json({ success: stopped });
      } catch (error: any) {
        console.error(`❌ [${logPrefix}] Failed to stop remote camera:`, error);
        res.status(500).json({
          success: false,
          error: error?.message || 'Failed to stop remote camera',
        });
      }
    }
  );
}
