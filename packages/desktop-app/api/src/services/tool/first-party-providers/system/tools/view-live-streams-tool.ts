import { StreamStateRepository } from '../../../../live-stream/stream-state-repository';
import { BaseTool } from '../../base-tool';
import { ToolExecutionContext } from '../../../tool-provider-types';

type StreamFrame = {
  type: 'visual' | 'terminal' | 'file' | 'video';
  path?: string;
  text?: string;
  timestamp: number;
};

type SnapshotEntry = {
  streamId: string;
  windowName?: string;
  appId?: string;
  status?: 'running' | 'ended' | 'error';
  frames?: StreamFrame[];
  updatedAt?: number;
};

type SerializedStream = {
  streamId: string;
  title: string;
  streamType: string;
  status: 'running' | 'ended' | 'error';
  latestFramePath?: string | null;
  frameCount: number;
  updatedAt: number;
};

export class ViewLiveStreamsTool extends BaseTool {
  constructor(private readonly liveStreamStateService: StreamStateRepository) {
    super();
  }

  get id(): string {
    return 'p1_system_view_live_streams';
  }

  get name(): string {
    return 'p1_system_view_live_streams';
  }

  get description(): string {
    return 'Return the current live stream snapshot metadata, including session asset references for any captured frames.';
  }

  get shortDescription(): string {
    return 'List live streams with session assets';
  }

  get categories(): string[] {
    return ['System'];
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {},
      required: [],
    };
  }

  async execute(_args: any, context?: ToolExecutionContext) {
    if (!context?.agentId || !context?.sessionId) {
      return this.createErrorResult(
        'Cannot list live streams without an active agent and session context.'
      );
    }

    try {
      const state = this.liveStreamStateService.loadState(context.agentId, context.sessionId);
      const streams = Object.values(state ?? {}) as SnapshotEntry[];

      if (streams.length === 0) {
        return this.createSuccessResult(
          { streams: [] },
          'ℹ️ No live streams are currently available for this session.'
        );
      }

      const serialized: SerializedStream[] = streams.map(stream => {
        const streamId = stream.streamId;
        const title = (stream.windowName && stream.windowName.trim()) || 'Live Stream';
        const streamType = stream.appId ?? 'other';
        const status = stream.status ?? 'running';
        const updatedAt =
          typeof stream.updatedAt === 'number' && Number.isFinite(stream.updatedAt)
            ? stream.updatedAt
            : Date.now();

        const frames = Array.isArray(stream.frames) ? stream.frames : [];
        const lastFrame = frames[frames.length - 1];
        const latestFramePath = lastFrame?.path ?? null;

        return {
          streamId,
          title,
          streamType,
          status,
          latestFramePath,
          frameCount: frames.length,
          updatedAt,
        };
      });

      const lines = serialized.map(stream => {
        const assetSrc = stream.latestFramePath ?? 'N/A';
        return `- ${stream.title} (${stream.streamType}, status: ${stream.status}, frames: ${stream.frameCount}) → ${assetSrc}`;
      });

      const message = [
        `📺 **Active Live Streams (${serialized.length})**`,
        ...lines,
        '',
        'Each entry includes the latest frame path and frame count.',
      ].join('\n');

      return this.createSuccessResult({ streams: serialized }, message);
    } catch (error: any) {
      return this.createErrorResult(error?.message || 'Failed to list live streams');
    }
  }
}
