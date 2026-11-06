/**
 * Mimic Subrouter
 *
 * Shared routes for avatar motion capture (mimic) functionality.
 * Used by both public and user remote access routers.
 *
 * Endpoints:
 * - POST /chats/{sessionId}/avatar/mimic-data - Receive tracking frames
 * - POST /chats/{sessionId}/avatar/mimic-record/start - Start recording
 * - POST /chats/{sessionId}/avatar/mimic-record/stop - Stop recording
 */

import { Response, Router, RequestHandler } from 'express';
import { container } from 'tsyringe';
import { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import { MotionRecordingService, MotionFrame } from '../services/core/motion/motion-recording-service';
import { emitEventToSession } from '../services/chat/chat-orchestrator-service';

const getMotionRecordingService = () => container.resolve(MotionRecordingService);

export interface MimicSubrouterOptions {
  /**
   * Security middleware to apply to routes
   */
  securityMiddleware: RequestHandler | RequestHandler[];

  /**
   * Optional crypto middleware for encrypted payloads (used by public routes)
   */
  cryptoMiddleware?: RequestHandler;

  /**
   * Log prefix for debug messages
   */
  logPrefix: string;

  /**
   * Function to extract agent ID from request
   */
  getEmployeeId: (req: RemoteAccessRequest) => string | undefined;
}

/**
 * Creates mimic routes and adds them to the provided router
 */
export function addMimicRoutes(router: Router, options: MimicSubrouterOptions): void {
  const { securityMiddleware, cryptoMiddleware, logPrefix, getEmployeeId } = options;

  // Build middleware chain
  const baseMiddleware: RequestHandler[] = Array.isArray(securityMiddleware)
    ? [...securityMiddleware]
    : [securityMiddleware];
  if (cryptoMiddleware) {
    baseMiddleware.push(cryptoMiddleware);
  }

  /**
   * Receive motion tracking data from client
   * This is called frequently (30fps) during mimic sessions
   */
  router.post(
    '/chats/:sessionId/avatar/mimic-data',
    ...baseMiddleware,
    async (req: RemoteAccessRequest, res: Response) => {
      try {
        const { sessionId } = req.params ?? {};
        const employeeId = getEmployeeId(req);

        if (!employeeId || !sessionId) {
          return res.status(400).json({ success: false, error: 'employeeId and sessionId required' });
        }

        const { streamId, frame, recordingId } = req.body ?? {};

        if (!streamId || !frame) {
          return res.status(400).json({ success: false, error: 'streamId and frame required' });
        }

        // Validate frame structure
        const motionFrame: MotionFrame = {
          t: frame.t ?? Date.now(),
          face: frame.face,
          pose: frame.pose,
          leftHand: frame.leftHand,
          rightHand: frame.rightHand,
        };

        // If recording, add frame to recording
        if (recordingId) {
          const recordingService = getMotionRecordingService();
          recordingService.addFrame(recordingId, motionFrame);
        }

        // Emit to avatar for real-time update
        emitEventToSession(sessionId, {
          type: 'avatar_mimic_data',
          streamId,
          frame: motionFrame,
        });

        res.json({ success: true });
      } catch (error: any) {
        console.error(`[${logPrefix}] Failed to process mimic data:`, error);
        res.status(500).json({
          success: false,
          error: error?.message || 'Failed to process mimic data',
        });
      }
    }
  );

  /**
   * Start recording motion data
   */
  router.post(
    '/chats/:sessionId/avatar/mimic-record/start',
    ...baseMiddleware,
    async (req: RemoteAccessRequest, res: Response) => {
      try {
        const { sessionId } = req.params ?? {};
        const employeeId = getEmployeeId(req);

        if (!employeeId || !sessionId) {
          return res.status(400).json({ success: false, error: 'employeeId and sessionId required' });
        }

        const { recordingId, name, fps, trackFace, trackPose, trackHands } = req.body ?? {};

        const recordingService = getMotionRecordingService();
        const result = recordingService.startRecording({
          employeeId,
          recordingId,
          name,
          fps: fps ?? 30,
          trackFace: trackFace ?? true,
          trackPose: trackPose ?? true,
          trackHands: trackHands ?? true,
        });

        console.log(
          `🎬 [${logPrefix}] Started mimic recording: ${result.id} for session ${sessionId}`
        );

        res.json({
          success: true,
          recordingId: result.id,
          name: result.name,
        });
      } catch (error: any) {
        console.error(`[${logPrefix}] Failed to start mimic recording:`, error);
        res.status(500).json({
          success: false,
          error: error?.message || 'Failed to start recording',
        });
      }
    }
  );

  /**
   * Stop recording and save
   */
  router.post(
    '/chats/:sessionId/avatar/mimic-record/stop',
    ...baseMiddleware,
    async (req: RemoteAccessRequest, res: Response) => {
      try {
        const { sessionId } = req.params ?? {};
        const employeeId = getEmployeeId(req);

        if (!employeeId || !sessionId) {
          return res.status(400).json({ success: false, error: 'employeeId and sessionId required' });
        }

        const { recordingId } = req.body ?? {};

        if (!recordingId) {
          return res.status(400).json({ success: false, error: 'recordingId required' });
        }

        const recordingService = getMotionRecordingService();
        const recording = await recordingService.stopRecording(recordingId);

        if (!recording) {
          return res.status(404).json({ success: false, error: 'Recording not found or empty' });
        }

        console.log(
          `🎬 [${logPrefix}] Stopped mimic recording: ${recordingId} (${recording.frameCount} frames)`
        );

        res.json({
          success: true,
          recording,
        });
      } catch (error: any) {
        console.error(`[${logPrefix}] Failed to stop mimic recording:`, error);
        res.status(500).json({
          success: false,
          error: error?.message || 'Failed to stop recording',
        });
      }
    }
  );

  /**
   * Cancel recording without saving
   */
  router.post(
    '/chats/:sessionId/avatar/mimic-record/cancel',
    ...baseMiddleware,
    async (req: RemoteAccessRequest, res: Response) => {
      try {
        const { sessionId } = req.params ?? {};
        const employeeId = getEmployeeId(req);

        if (!employeeId || !sessionId) {
          return res.status(400).json({ success: false, error: 'employeeId and sessionId required' });
        }

        const { recordingId } = req.body ?? {};

        if (!recordingId) {
          return res.status(400).json({ success: false, error: 'recordingId required' });
        }

        const recordingService = getMotionRecordingService();
        const cancelled = recordingService.cancelRecording(recordingId);

        console.log(`🎬 [${logPrefix}] Cancelled mimic recording: ${recordingId}`);

        res.json({ success: true, cancelled });
      } catch (error: any) {
        console.error(`[${logPrefix}] Failed to cancel mimic recording:`, error);
        res.status(500).json({
          success: false,
          error: error?.message || 'Failed to cancel recording',
        });
      }
    }
  );
}
