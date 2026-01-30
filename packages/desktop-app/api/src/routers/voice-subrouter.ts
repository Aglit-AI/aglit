/**
 * Voice Subrouter
 *
 * Shared routes for voice conversation functionality.
 * Used by both public and user remote access routers.
 *
 * Endpoints:
 * - POST /voice/start - Initialize voice session
 * - POST /voice/{voiceSessionId}/audio - Send audio chunk
 * - GET /voice/{voiceSessionId}/stream - SSE stream for events
 * - POST /voice/{voiceSessionId}/stop - Stop session
 */
import { Response, Router, RequestHandler } from 'express';
import { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware.js';
import { voiceSessionService, VoiceEvent } from '../services/voice/voice-session-service.js';

export interface VoiceSubrouterOptions {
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
   * Function to extract agent ID from request (different in public vs user context)
   */
  getAgentId: (req: RemoteAccessRequest) => string | undefined;

  /**
   * Optional: Function to send message to LLM and get response
   * If not provided, transcriptions are returned without LLM response
   */
  sendMessageToLLM?: (
    sessionId: string,
    agentId: string,
    message: string,
    onChunk?: (chunk: string) => void
  ) => Promise<string>;
}

/**
 * Creates voice routes and adds them to the provided router
 */
export function addVoiceRoutes(router: Router, options: VoiceSubrouterOptions): void {
  const { securityMiddleware, cryptoMiddleware, logPrefix, getAgentId, sendMessageToLLM } = options;

  // Build middleware chain for JSON endpoints
  const jsonMiddleware: RequestHandler[] = Array.isArray(securityMiddleware)
    ? [...securityMiddleware]
    : [securityMiddleware];
  if (cryptoMiddleware) {
    jsonMiddleware.push(cryptoMiddleware);
  }

  // Build middleware chain for SSE endpoints (no crypto needed for event stream)
  const sseMiddleware: RequestHandler[] = Array.isArray(securityMiddleware)
    ? [...securityMiddleware]
    : [securityMiddleware];

  // POST /voice/start - Initialize voice session
  router.post(
    '/voice/start',
    ...jsonMiddleware,
    async (req: RemoteAccessRequest, res: Response) => {
      try {
        const agentId = getAgentId(req);

        if (!agentId) {
          return res.status(400).json({ success: false, error: 'Agent ID is required' });
        }

        const { sessionId, sampleRate, language } = req.body ?? {};

        if (!sessionId) {
          return res.status(400).json({ success: false, error: 'sessionId is required' });
        }

        const session = await voiceSessionService.createSession({
          sessionId,
          agentId,
          sampleRate: sampleRate || 16000,
          language: language || 'en',
        });

        console.log(`🎤 [${logPrefix}] Voice session started: ${session.id}`);

        res.json({
          success: true,
          voiceSessionId: session.id,
        });
      } catch (error: any) {
        console.error(`❌ [${logPrefix}] Failed to start voice session:`, error);
        res.status(500).json({
          success: false,
          error: error?.message || 'Failed to start voice session',
        });
      }
    }
  );

  // POST /voice/{voiceSessionId}/audio - Send audio chunk
  router.post(
    '/voice/:voiceSessionId/audio',
    ...jsonMiddleware,
    async (req: RemoteAccessRequest, res: Response) => {
      try {
        const { voiceSessionId } = req.params ?? {};
        const agentId = getAgentId(req);

        if (!agentId) {
          return res.status(400).json({ success: false, error: 'Agent ID is required' });
        }

        if (!voiceSessionId) {
          return res.status(400).json({ success: false, error: 'voiceSessionId is required' });
        }

        const session = voiceSessionService.getSession(voiceSessionId);
        if (!session) {
          return res.status(404).json({ success: false, error: 'Voice session not found' });
        }

        const { audio, isFinal } = req.body ?? {};

        if (!audio) {
          return res.status(400).json({ success: false, error: 'audio is required' });
        }

        // Decode base64 audio
        let audioBuffer: Buffer;
        try {
          // Handle data URL format (data:audio/webm;base64,...)
          let base64Data = audio;
          if (base64Data.startsWith('data:')) {
            const commaIndex = base64Data.indexOf(',');
            if (commaIndex > 0) {
              base64Data = base64Data.substring(commaIndex + 1);
            }
          }
          audioBuffer = Buffer.from(base64Data, 'base64');
        } catch {
          return res.status(400).json({ success: false, error: 'Invalid base64 audio data' });
        }

        // Process audio
        const result = await voiceSessionService.processAudio(voiceSessionId, audioBuffer, isFinal);

        if (!result.success) {
          return res.status(400).json({ success: false, error: result.error });
        }

        // If we got a transcription and have LLM integration, process it
        if (result.transcription && sendMessageToLLM) {
          console.log(
            `🎤 [VoiceLatency] Transcription routed session=${session.chatSessionId} voiceSessionId=${voiceSessionId} chars=${result.transcription.length}`
          );
          // Send transcription to LLM in background
          processLLMResponse(
            voiceSessionId,
            session.chatSessionId,
            agentId,
            result.transcription,
            sendMessageToLLM,
            logPrefix
          ).catch(err => {
            console.error(`❌ [${logPrefix}] LLM processing failed:`, err);
          });
        }

        res.json({
          success: true,
          transcription: result.transcription,
        });
      } catch (error: any) {
        console.error(`❌ [${logPrefix}] Failed to process voice audio:`, error);
        res.status(500).json({
          success: false,
          error: error?.message || 'Failed to process audio',
        });
      }
    }
  );

  // GET /voice/{voiceSessionId}/stream - SSE stream for events
  router.get(
    '/voice/:voiceSessionId/stream',
    ...sseMiddleware,
    async (req: RemoteAccessRequest, res: Response) => {
      const { voiceSessionId } = req.params ?? {};

      if (!voiceSessionId) {
        return res.status(400).json({ success: false, error: 'voiceSessionId is required' });
      }

      const session = voiceSessionService.getSession(voiceSessionId);
      if (!session) {
        return res.status(404).json({ success: false, error: 'Voice session not found' });
      }

      // Set up SSE headers
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.status(200);

      // Flush headers
      if (typeof (res as any).flushHeaders === 'function') {
        (res as any).flushHeaders();
      } else {
        res.write(':\n\n'); // Force socket flush
      }

      // Helper for safe writes
      const safeWrite = (data: string): boolean => {
        if (res.writableEnded) return false;
        try {
          const ok = res.write(data);
          return ok;
        } catch (error) {
          console.error(`❌ [${logPrefix}] SSE write failed:`, error);
          return false;
        }
      };

      // Send initial state
      safeWrite(
        `data: ${JSON.stringify({
          type: 'state_change',
          data: { state: session.state },
          timestamp: Date.now(),
        })}\n\n`
      );

      // Subscribe to events
      const unsubscribe = voiceSessionService.subscribe(voiceSessionId, (event: VoiceEvent) => {
        safeWrite(`data: ${JSON.stringify(event)}\n\n`);
      });

      // Keep-alive every 30s
      const keepAlive = setInterval(() => {
        if (res.writableEnded) {
          clearInterval(keepAlive);
          unsubscribe();
          return;
        }
        if (!safeWrite(': keep-alive\n\n')) {
          clearInterval(keepAlive);
          unsubscribe();
        }
      }, 30000);

      // Cleanup on disconnect
      req.on('close', () => {
        clearInterval(keepAlive);
        unsubscribe();
        console.log(`🎤 [${logPrefix}] Voice SSE stream closed for ${voiceSessionId}`);
      });
    }
  );

  // POST /voice/{voiceSessionId}/stop - Stop session
  router.post(
    '/voice/:voiceSessionId/stop',
    ...jsonMiddleware,
    async (req: RemoteAccessRequest, res: Response) => {
      try {
        const { voiceSessionId } = req.params ?? {};

        if (!voiceSessionId) {
          return res.status(400).json({ success: false, error: 'voiceSessionId is required' });
        }

        const stopped = await voiceSessionService.stopSession(voiceSessionId);

        console.log(`🎤 [${logPrefix}] Voice session stopped: ${voiceSessionId}`);

        res.json({ success: stopped });
      } catch (error: any) {
        console.error(`❌ [${logPrefix}] Failed to stop voice session:`, error);
        res.status(500).json({
          success: false,
          error: error?.message || 'Failed to stop voice session',
        });
      }
    }
  );
}

/**
 * Process LLM response in background and generate TTS
 */
async function processLLMResponse(
  voiceSessionId: string,
  chatSessionId: string,
  agentId: string,
  transcription: string,
  sendMessageToLLM: (
    sessionId: string,
    agentId: string,
    message: string,
    onChunk?: (chunk: string) => void
  ) => Promise<string>,
  logPrefix: string
): Promise<void> {
  try {
    // Stream LLM chunks to client
    let fullResponse = '';
    const llmStartedAt = Date.now();
    let firstChunkAt: number | null = null;
    console.log(
      `🎤 [VoiceLatency] LLM start session=${chatSessionId} voiceSessionId=${voiceSessionId} chars=${transcription.length}`
    );

    const response = await sendMessageToLLM(
      chatSessionId,
      agentId,
      transcription,
      (chunk: string) => {
        if (!firstChunkAt) {
          firstChunkAt = Date.now();
          console.log(
            `🎤 [VoiceLatency] LLM first chunk session=${chatSessionId} voiceSessionId=${voiceSessionId} ms=${firstChunkAt - llmStartedAt}`
          );
        }
        fullResponse += chunk;
        voiceSessionService.emitLLMChunk(voiceSessionId, chunk, false);
      }
    );

    // Emit complete response
    voiceSessionService.emitLLMChunk(voiceSessionId, response, true);
    console.log(
      `🎤 [VoiceLatency] LLM complete session=${chatSessionId} voiceSessionId=${voiceSessionId} ms=${Date.now() - llmStartedAt} chars=${response.length}`
    );

    // Generate TTS for the response
    if (response) {
      await voiceSessionService.generateTTSResponse(voiceSessionId, response);
    }
  } catch (error: any) {
    console.error(`❌ [${logPrefix}] Failed to process LLM response:`, error);
    // Error will be emitted to client via the session service
  }
}
