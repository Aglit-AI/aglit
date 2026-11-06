import { BaseTool } from '../../base-tool';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { CameraCaptureService } from '../../../../core/camera/camera-capture-service';
import { RemoteCameraService } from '../../../../core/camera/remote-camera-service';
import { emitEventToSession } from '../../../../chat/chat-orchestrator-service';

type CameraAction = 'list' | 'view' | 'capture' | 'update' | 'delete';
type CameraSource = 'desktop' | 'remote';

function assertNever(x: never): never {
  throw new Error(`Unexpected action: ${x}`);
}

function formatLatestFrameText(stream: any): string | null {
  const uri =
    typeof stream?.latestFrameSessionAssetUri === 'string'
      ? stream.latestFrameSessionAssetUri.trim()
      : '';
  const abs =
    typeof stream?.latestFrameAbsolutePath === 'string'
      ? stream.latestFrameAbsolutePath.trim()
      : '';
  if (uri && abs) {
    return `Latest frame: ${uri}\nAbsolute path: ${abs}`;
  }
  if (uri) {
    return `Latest frame: ${uri}`;
  }
  if (abs) {
    return `Latest frame: ${abs}`;
  }
  return null;
}

function getStreamSortTimestamp(stream: any): number {
  const latest =
    typeof stream?.latestFrameTimestamp === 'number' && Number.isFinite(stream.latestFrameTimestamp)
      ? stream.latestFrameTimestamp
      : 0;
  if (latest > 0) return latest;
  const updated = typeof stream?.updatedAt === 'string' ? Date.parse(stream.updatedAt) : Number.NaN;
  if (Number.isFinite(updated)) return updated;
  const started = typeof stream?.startedAt === 'string' ? Date.parse(stream.startedAt) : Number.NaN;
  if (Number.isFinite(started)) return started;
  return 0;
}

function pickMostRecentStream(streams: any[]): any | null {
  if (!Array.isArray(streams) || streams.length === 0) return null;
  const active = streams.filter(s => s?.status === 'running' || s?.status === 'pending');
  const candidates = active.length > 0 ? active : streams;
  const sorted = [...candidates].sort(
    (a, b) => getStreamSortTimestamp(b) - getStreamSortTimestamp(a)
  );
  return sorted[0] ?? null;
}

function parseFps(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(n)) {
    return null;
  }
  return n;
}

function clampRemoteFps(fps: number | null | undefined): number {
  // Remote camera capture supports fractional FPS (e.g. 0.5 = 1 frame per 2s).
  const raw = typeof fps === 'number' && Number.isFinite(fps) ? fps : 0.5;
  return Math.max(0.1, Math.min(30, raw));
}

function normalizeDesktopFps(fps: unknown): number | undefined {
  // Desktop camera capture helper expects an integer-ish FPS; keep it sane.
  const parsed = parseFps(fps);
  if (parsed === null) {
    return undefined;
  }
  const rounded = Math.round(parsed);
  return Math.max(1, Math.min(30, rounded));
}

function isNoDesktopCameraDevicesError(error: unknown): boolean {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : error && typeof error === 'object' && 'message' in error
          ? String((error as any).message ?? '')
          : '';
  const normalized = message.trim().toLowerCase();
  return (
    normalized.includes('no camera devices available') ||
    normalized.includes('no camera devices') ||
    normalized.includes('no camera device')
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function parseIsoTimestampMs(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function needsWarmFrame(stream: any, warmupMs: number): boolean {
  if (!stream || stream.status !== 'running') return false;

  // If we have a frame counter (remote streams), require at least 2 frames before returning.
  if (typeof stream.frameCount === 'number' && Number.isFinite(stream.frameCount)) {
    if (stream.frameCount < 2) return true;
  }

  const latest =
    typeof stream.latestFrameTimestamp === 'number' && Number.isFinite(stream.latestFrameTimestamp)
      ? stream.latestFrameTimestamp
      : 0;
  if (!latest) return true;

  const startedAtMs = parseIsoTimestampMs(stream.startedAt);
  if (startedAtMs === null) return false;

  return latest < startedAtMs + warmupMs;
}

async function waitForWarmFrame(params: {
  stream: any;
  getStream: (streamId: string) => any | null;
  warmupMs?: number;
  maxWaitMs?: number;
  pollMs?: number;
}): Promise<any> {
  const warmupMs = typeof params.warmupMs === 'number' ? params.warmupMs : 2000;
  const pollMs = typeof params.pollMs === 'number' ? params.pollMs : 250;
  const maxWaitMs = typeof params.maxWaitMs === 'number' ? params.maxWaitMs : warmupMs + 750;

  const initial = params.stream;
  const streamId = typeof initial?.streamId === 'string' ? initial.streamId : '';
  if (!streamId) return initial;

  // Never block on pending streams (remote permission prompt path).
  if (initial?.status === 'pending') return initial;

  if (!needsWarmFrame(initial, warmupMs)) return initial;

  const deadline = Date.now() + maxWaitMs;
  let last = initial;

  while (Date.now() < deadline) {
    await sleep(pollMs);
    const next = params.getStream(streamId);
    if (!next) return last;
    last = next;

    if (next?.status === 'pending') return next;
    if (next?.status !== 'running') return next;
    if (!needsWarmFrame(next, warmupMs)) return next;
  }

  return last;
}

export class CameraTool extends BaseTool {
  constructor(
    private readonly cameraService: CameraCaptureService,
    private readonly remoteCameraService?: RemoteCameraService
  ) {
    super();
  }

  get id(): string {
    return 'p1_camera';
  }

  get shortDescription(): string {
    return 'Manage camera streams and devices';
  }

  get categories(): string[] {
    return ['System'];
  }

  get providerId(): string {
    return 'system';
  }

  async execute(args: Record<string, any>, context?: ToolExecutionContext) {
    const rawSource = typeof args.source === 'string' ? args.source : undefined;
    const source: CameraSource = rawSource === 'desktop' ? 'desktop' : 'remote';
    const rawAction = args.action ?? args.operation;
    const action =
      rawAction === 'list' ||
      rawAction === 'view' ||
      rawAction === 'capture' ||
      rawAction === 'update' ||
      rawAction === 'delete'
        ? (rawAction as CameraAction)
        : undefined;

    if (!action) {
      return this.createErrorResult(
        `Unknown or missing action for camera tool. Use one of: list, view, capture, update, delete.`,
        { windowId: 'system' }
      );
    }

    // Convenience: allow view without streamId (returns the most recent active stream).
    // This makes the common "take a photo" workflow fast: capture -> view (no streamId juggling).
    if (action === 'view' && !args.streamId) {
      const streams = [
        ...this.cameraService.listStreams(),
        ...(this.remoteCameraService?.listStreams() ?? []),
      ];
      const picked = pickMostRecentStream(streams);
      if (!picked) {
        return this.createErrorResult(
          "No camera streams found. Use action: 'capture' to start one first.",
          { windowId: 'system' }
        );
      }

      // Small warm-up delay/poll: avoids returning the "camera warming up" frame when available.
      const getStream = (streamId: string) =>
        this.cameraService.getStream(streamId) ?? this.remoteCameraService?.getStream(streamId);
      const stream = await waitForWarmFrame({ stream: picked, getStream });

      const payload = { success: true, stream };
      const latestFrameText = formatLatestFrameText(stream);
      return this.createSuccessResult(
        payload,
        stream.streamId ?? 'system',
        `📷 Camera stream ${stream.streamId} is ${stream.status}.${latestFrameText ? `\n${latestFrameText}` : ''}`
      );
    }

    // Handle remote camera source
    if (source === 'remote') {
      return this.executeRemote(action, args, context);
    }

    // Desktop camera source (native capture on macOS/Windows)
    if (process.platform !== 'darwin' && process.platform !== 'win32') {
      return this.createErrorResult(
        "Desktop camera capture is only available on macOS and Windows. Use source: 'remote' for browser capture.",
        { windowId: 'system' }
      );
    }

    switch (action) {
      case 'list': {
        const includeDevices = args.includeDevices !== false;
        const cameras = includeDevices ? await this.cameraService.listDevices() : [];
        const desktopStreams = this.cameraService.listStreams();
        const remoteStreams = this.remoteCameraService?.listStreams() ?? [];
        const streams = [...desktopStreams, ...remoteStreams];
        const payload = { success: true, cameras, streams };
        return this.createSuccessResult(
          payload,
          'system',
          `📷 Found ${cameras.length} camera device(s) and ${streams.length} active stream(s).`
        );
      }

      case 'view': {
        const streamId = args.streamId as string | undefined;
        if (!streamId) {
          return this.createErrorResult('streamId is required for view', { windowId: 'system' });
        }
        // Check both desktop and remote streams
        const getStream = (id: string) =>
          this.cameraService.getStream(id) ?? this.remoteCameraService?.getStream(id);
        const picked = getStream(streamId);
        const stream = picked ? await waitForWarmFrame({ stream: picked, getStream }) : null;
        const success = Boolean(stream);
        const payload = {
          success,
          stream: stream ?? null,
          message: stream ? undefined : 'Stream not found',
        };
        const latestFrameText = stream ? formatLatestFrameText(stream) : null;
        return this.createSuccessResult(
          payload,
          stream?.streamId ?? 'system',
          stream
            ? `📷 Camera stream ${streamId} is ${stream.status}.${latestFrameText ? `\n${latestFrameText}` : ''}`
            : `⚠️ Camera stream ${streamId} not found.`
        );
      }

      case 'capture': {
        if (!context?.employeeId || !context?.sessionId) {
          return this.createErrorResult('Camera streams require an active session.', {
            windowId: 'system',
          });
        }

        let started;
        try {
          started = await this.cameraService.startStream({
            employeeId: context.employeeId,
            sessionId: context.sessionId,
            deviceId: args.deviceId,
            fps: normalizeDesktopFps(args.fps),
            width: args.width,
            height: args.height,
            label: args.label,
          });
        } catch (error) {
          // If desktop capture was explicitly requested but no local camera exists,
          // transparently fall back to remote capture (phone/browser camera) for remote chats.
          if (
            source === 'desktop' &&
            this.remoteCameraService &&
            isNoDesktopCameraDevicesError(error)
          ) {
            console.warn(
              `📷 [CameraTool] Desktop camera unavailable for session ${context.sessionId}; falling back to remote capture.`
            );
            return this.executeRemote('capture', args, context);
          }
          return this.createErrorResult(
            error instanceof Error ? error.message : 'Failed to start camera stream',
            { windowId: 'system' }
          );
        }

        // Give the camera a moment to warm up so "latestFrame*" typically points at a real frame.
        const stream = await waitForWarmFrame({
          stream: started,
          getStream: id => this.cameraService.getStream(id),
        });

        const payload = { success: true, stream };
        return this.createSuccessResult(
          payload,
          stream.streamId,
          `📷 Camera stream started (${stream.streamId}).`
        );
      }

      case 'update': {
        const streamId = args.streamId as string | undefined;
        if (!streamId) {
          return this.createErrorResult('streamId is required for update', { windowId: 'system' });
        }

        const stream = await this.cameraService.updateStream({
          streamId,
          deviceId: args.deviceId,
          fps: normalizeDesktopFps(args.fps),
          width: args.width,
          height: args.height,
          label: args.label,
        });

        const success = Boolean(stream);
        const payload = {
          success,
          stream: stream ?? null,
          message: stream ? undefined : 'Stream not found',
        };
        return this.createSuccessResult(
          payload,
          stream?.streamId ?? 'system',
          stream
            ? `📷 Camera stream updated (${streamId}).`
            : `⚠️ Camera stream ${streamId} not found.`
        );
      }

      case 'delete': {
        const streamId = args.streamId as string | undefined;
        if (!streamId) {
          return this.createErrorResult('streamId is required for delete', { windowId: 'system' });
        }

        const stopped = await this.cameraService.stopStream(streamId, { remove: true });
        const payload = {
          success: stopped,
          stream: this.cameraService.getStream(streamId),
          message: stopped ? undefined : 'Stream not found',
        };
        return this.createSuccessResult(
          payload,
          streamId,
          stopped
            ? `📷 Camera stream stopped (${streamId}).`
            : `⚠️ Camera stream ${streamId} not found.`
        );
      }

      default:
        return assertNever(action);
    }
  }

  /**
   * Handle remote camera operations
   * Requests the client's device camera instead of the desktop camera
   */
  private async executeRemote(
    action: CameraAction,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ) {
    if (!this.remoteCameraService) {
      return this.createErrorResult('Remote camera service not available.', {
        windowId: 'system',
      });
    }

    switch (action) {
      case 'list': {
        // For remote, we can only list active streams (no device enumeration)
        const streams = this.remoteCameraService.listStreams();
        const payload = { success: true, cameras: [], streams };
        return this.createSuccessResult(
          payload,
          'system',
          `📷 Found ${streams.length} active remote camera stream(s).`
        );
      }

      case 'view': {
        const streamId = args.streamId as string | undefined;
        if (!streamId) {
          return this.createErrorResult('streamId is required for view', { windowId: 'system' });
        }
        const picked = this.remoteCameraService.getStream(streamId);
        const stream = picked
          ? await waitForWarmFrame({
              stream: picked,
              getStream: id => this.remoteCameraService!.getStream(id),
            })
          : null;
        const success = Boolean(stream);
        const payload = {
          success,
          stream: stream ?? null,
          message: stream ? undefined : 'Stream not found',
        };
        const latestFrameText = stream ? formatLatestFrameText(stream) : null;
        return this.createSuccessResult(
          payload,
          stream?.streamId ?? 'system',
          stream
            ? `📷 Remote camera stream ${streamId} is ${stream.status}.${latestFrameText ? `\n${latestFrameText}` : ''}`
            : `⚠️ Remote camera stream ${streamId} not found.`
        );
      }

      case 'capture': {
        if (!context?.employeeId || !context?.sessionId) {
          return this.createErrorResult('Camera streams require an active session.', {
            windowId: 'system',
          });
        }

        // Create a pending stream and emit event to client
        const stream = await this.remoteCameraService.createPendingStream({
          employeeId: context.employeeId,
          sessionId: context.sessionId,
          fps: clampRemoteFps(parseFps(args.fps)),
          width: args.width,
          height: args.height,
          label: args.label ?? 'Camera',
          facingMode: args.facingMode,
        });

        // Emit event to client requesting camera access
        console.log(
          `📷 [CameraTool] Emitting remote_camera_request event for session ${context.sessionId}, stream ${stream.streamId}`
        );
        const eventEmitted = emitEventToSession(context.sessionId, {
          type: 'remote_camera_request',
          sessionId: context.sessionId,
          data: {
            streamId: stream.streamId,
            fps: stream.fps,
            width: stream.width,
            height: stream.height,
            label: stream.label,
            facingMode: stream.facingMode,
          },
        });
        console.log(`📷 [CameraTool] Event emitted: ${eventEmitted}`);

        if (!eventEmitted) {
          // emitEventToSession can return false when no direct invocation entry exists,
          // even though the global session stream may still receive the event.
          // Keep the stream pending so SSE replay can recover delivery.
          console.warn(
            `📷 [CameraTool] No direct session emitter for ${context.sessionId}; keeping stream ${stream.streamId} pending for replay.`
          );
        }

        const payload = {
          success: true,
          stream,
          message: eventEmitted
            ? 'Remote camera request sent to client. Waiting for user to grant camera permission.'
            : 'Remote camera request queued. Waiting for client stream delivery and camera permission.',
        };
        return this.createSuccessResult(
          payload,
          stream.streamId,
          eventEmitted
            ? `📷 Remote camera request sent (${stream.streamId}). Waiting for client to start capturing.`
            : `📷 Remote camera request queued (${stream.streamId}). Waiting for client stream delivery.`
        );
      }

      case 'update': {
        // Remote camera updates are limited - we can only update the label
        const streamId = args.streamId as string | undefined;
        if (!streamId) {
          return this.createErrorResult('streamId is required for update', { windowId: 'system' });
        }

        const stream = this.remoteCameraService.getStream(streamId);
        if (!stream) {
          return this.createErrorResult('Stream not found', { windowId: 'system' });
        }

        // For remote streams, we can't change fps/resolution without restarting
        // Just return the current stream info
        const payload = {
          success: true,
          stream,
          message:
            'Remote camera streams cannot be updated. Delete and create a new stream instead.',
        };
        return this.createSuccessResult(
          payload,
          stream.streamId,
          `📷 Remote camera streams cannot be updated. Use delete + create instead.`
        );
      }

      case 'delete': {
        const streamId = args.streamId as string | undefined;
        if (!streamId) {
          return this.createErrorResult('streamId is required for delete', { windowId: 'system' });
        }

        const stopped = await this.remoteCameraService.stopStream(streamId, 'user_stopped');
        const payload = {
          success: stopped,
          message: stopped ? undefined : 'Stream not found',
        };
        return this.createSuccessResult(
          payload,
          streamId,
          stopped
            ? `📷 Remote camera stream stopped (${streamId}).`
            : `⚠️ Remote camera stream ${streamId} not found.`
        );
      }

      default:
        return assertNever(action);
    }
  }
}
