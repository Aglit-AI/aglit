import { BaseTool } from '../../base-tool';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { CameraCaptureService } from '../../../../core/camera/camera-capture-service';

type CameraOperation = 'list' | 'get' | 'create' | 'update' | 'delete';

export class CameraTool extends BaseTool {
  constructor(private readonly cameraService: CameraCaptureService) {
    super();
  }

  get id(): string {
    return 'p1_system_camera';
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

  get autoExecute(): string[] {
    return ['list', 'get'];
  }

  async execute(args: Record<string, any>, context?: ToolExecutionContext) {
    if (process.platform !== 'darwin') {
      return this.createErrorResult('Camera capture is only available on macOS.', {
        windowId: 'system',
      });
    }

    const operation = args.operation as CameraOperation | undefined;
    if (!operation) {
      return this.createErrorResult('operation is required', { windowId: 'system' });
    }

    switch (operation) {
      case 'list': {
        const includeDevices = args.includeDevices !== false;
        const cameras = includeDevices ? await this.cameraService.listDevices() : [];
        const streams = this.cameraService.listStreams();
        const payload = { success: true, operation: 'list', cameras, streams };
        return this.createSuccessResult(
          payload,
          'system',
          `📷 Found ${cameras.length} camera device(s) and ${streams.length} active stream(s).`
        );
      }

      case 'get': {
        const streamId = args.streamId as string | undefined;
        if (!streamId) {
          return this.createErrorResult('streamId is required for get', { windowId: 'system' });
        }
        const stream = this.cameraService.getStream(streamId);
        const success = Boolean(stream);
        const payload = {
          success,
          operation: 'get',
          stream: stream ?? null,
          message: stream ? undefined : 'Stream not found',
        };
        return this.createSuccessResult(
          payload,
          stream?.streamId ?? 'system',
          stream ? `📷 Camera stream ${streamId} is active.` : `⚠️ Camera stream ${streamId} not found.`
        );
      }

      case 'create': {
        if (!context?.agentId || !context?.sessionId) {
          return this.createErrorResult('Camera streams require an active session.', {
            windowId: 'system',
          });
        }

        const stream = await this.cameraService.startStream({
          agentId: context.agentId,
          sessionId: context.sessionId,
          deviceId: args.deviceId,
          fps: args.fps,
          width: args.width,
          height: args.height,
          label: args.label,
        });

        const payload = { success: true, operation: 'created', stream };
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
          fps: args.fps,
          width: args.width,
          height: args.height,
          label: args.label,
        });

        const success = Boolean(stream);
        const payload = {
          success,
          operation: 'updated',
          stream: stream ?? null,
          message: stream ? undefined : 'Stream not found',
        };
        return this.createSuccessResult(
          payload,
          stream?.streamId ?? 'system',
          stream ? `📷 Camera stream updated (${streamId}).` : `⚠️ Camera stream ${streamId} not found.`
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
          operation: 'deleted',
          stream: this.cameraService.getStream(streamId),
          message: stopped ? undefined : 'Stream not found',
        };
        return this.createSuccessResult(
          payload,
          streamId,
          stopped ? `📷 Camera stream stopped (${streamId}).` : `⚠️ Camera stream ${streamId} not found.`
        );
      }

      default:
        return this.createErrorResult(`Unsupported operation: ${operation}`, {
          windowId: 'system',
        });
    }
  }
}
